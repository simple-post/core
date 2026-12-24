import OpenAI from "openai";
import { clip, MAX_HOPS, MAX_RESULT_CHARS, toolSchema, type AssistantProvider } from "./assistant.js";
import type { EvalUsage } from "./report.js";

/** List prices in USD per million tokens, for the cost estimate. */
const OPENAI_PRICES: Record<string, { input: number; output: number; cachedInput: number }> = {
  "gpt-6-luna": { input: 0.1, output: 0.5, cachedInput: 0.01 },
  "gpt-6.2-sol": { input: 2, output: 10, cachedInput: 0.2 },
};

/**
 * ChatGPT models through the OpenAI Responses API with SimplePost's tools as
 * function tools. The loop runs here, so every call passes the eval guard
 * before it reaches DEV. OpenAI caches repeated prefixes automatically.
 */
export function chatgptProvider(options: { model: string; apiKey?: string; client?: OpenAI }): AssistantProvider {
  const client = options.client ?? new OpenAI(options.apiKey ? { apiKey: options.apiKey } : {});
  return {
    name: "chatgpt",
    model: options.model,
    async ask(prompt, box, system) {
      const tools: OpenAI.Responses.FunctionTool[] = box.definitions.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description ?? null,
        parameters: toolSchema(tool.inputSchema),
        strict: false,
      }));
      const usage: EvalUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
      const log: string[] = [`user: ${prompt}`];
      const texts: string[] = [];
      let stopReason: string | undefined;
      let input: OpenAI.Responses.ResponseCreateParams["input"] = prompt;
      let previous: string | undefined;
      let hop = 0;
      for (; hop < MAX_HOPS; hop++) {
        const response: OpenAI.Responses.Response = await client.responses.create({
          model: options.model,
          instructions: system,
          tools,
          input,
          ...(previous ? { previous_response_id: previous } : {}),
        });
        const cached = response.usage?.input_tokens_details?.cached_tokens ?? 0;
        usage.inputTokens += (response.usage?.input_tokens ?? 0) - cached;
        usage.outputTokens += response.usage?.output_tokens ?? 0;
        usage.cacheReadTokens! += cached;
        stopReason = response.incomplete_details?.reason ?? response.status ?? undefined;
        const calls: OpenAI.Responses.ResponseFunctionToolCall[] = [];
        for (const item of response.output) {
          if (item.type === "function_call") calls.push(item);
          else if (item.type === "message")
            for (const part of item.content)
              if (part.type === "output_text") {
                texts.push(part.text);
                log.push(`assistant: ${part.text}`);
              } else if (part.type === "refusal") {
                stopReason = "refusal";
                log.push(`assistant: [refusal] ${part.refusal}`);
              }
        }
        if (!calls.length || stopReason === "refusal") break;
        const outputs: OpenAI.Responses.ResponseInputItem.FunctionCallOutput[] = [];
        for (const call of calls) {
          log.push(`tool → ${call.name} ${clip(call.arguments, 300)}`);
          let args: Record<string, unknown> | undefined;
          try {
            args = JSON.parse(call.arguments || "{}") as Record<string, unknown>;
          } catch {
            log.push("tool ← error invalid JSON arguments");
            outputs.push({
              type: "function_call_output",
              call_id: call.call_id,
              output: "Error: invalid JSON arguments",
            });
            continue;
          }
          const outcome = await box.invoke(call.name, args);
          log.push(`tool ← ${outcome.isError ? "error " : ""}${clip(outcome.text, 300)}`);
          const text = clip(outcome.text || "(empty result)", MAX_RESULT_CHARS);
          outputs.push({
            type: "function_call_output",
            call_id: call.call_id,
            output: outcome.isError ? `Error: ${text}` : text,
          });
        }
        input = outputs;
        previous = response.id;
      }
      if (hop === MAX_HOPS) stopReason = "tool_limit";
      const price = OPENAI_PRICES[options.model];
      const costUsd = price
        ? (usage.inputTokens * price.input +
            usage.outputTokens * price.output +
            (usage.cacheReadTokens ?? 0) * price.cachedInput) /
          1_000_000
        : undefined;
      return { text: texts.join("\n"), usage, costUsd, stopReason, transcript: log.join("\n") };
    },
  };
}
