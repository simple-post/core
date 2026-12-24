import Anthropic from "@anthropic-ai/sdk";
import { clip, MAX_HOPS, MAX_RESULT_CHARS, toolSchema, type AssistantProvider } from "./assistant.js";
import type { EvalUsage } from "./report.js";

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

/** List prices in USD per million tokens (prompts up to 100K tokens), for the cost estimate. */
const CLAUDE_PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
};

/**
 * Claude through the Messages API with SimplePost's tools as client tools. The
 * loop runs here, so every call passes the eval guard before it reaches DEV.
 * The tool definitions and system prompt repeat on every hop and scenario, so
 * the request is cached; repeats cost a tenth of the input price.
 */
export function claudeProvider(options: {
  model: string;
  effort: ClaudeEffort;
  /** Without a key the SDK uses the `ant auth login` profile. */
  apiKey?: string;
  client?: Anthropic;
}): AssistantProvider {
  const client = options.client ?? new Anthropic(options.apiKey ? { apiKey: options.apiKey } : {});
  return {
    name: "claude",
    model: options.model,
    async ask(prompt, box, system) {
      const tools: Anthropic.Tool[] = box.definitions.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        input_schema: toolSchema(tool.inputSchema) as Anthropic.Tool.InputSchema,
      }));
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }];
      const usage: EvalUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      const log: string[] = [`user: ${prompt}`];
      const texts: string[] = [];
      let stopReason: string | undefined;
      let hop = 0;
      for (; hop < MAX_HOPS; hop++) {
        const message = await client.messages.create({
          model: options.model,
          max_tokens: 16000,
          cache_control: { type: "ephemeral" },
          thinking: { type: "adaptive" },
          output_config: { effort: options.effort },
          system,
          tools,
          messages,
        });
        usage.inputTokens += message.usage.input_tokens;
        usage.outputTokens += message.usage.output_tokens;
        usage.cacheReadTokens! += message.usage.cache_read_input_tokens ?? 0;
        usage.cacheWriteTokens! += message.usage.cache_creation_input_tokens ?? 0;
        stopReason = message.stop_reason ?? undefined;
        if (stopReason === "refusal") {
          log.push("assistant: [refusal]");
          break;
        }
        for (const block of message.content)
          if (block.type === "text") {
            texts.push(block.text);
            log.push(`assistant: ${block.text}`);
          }
        if (stopReason !== "tool_use") break;
        messages.push({ role: "assistant", content: message.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const block of message.content) {
          if (block.type !== "tool_use") continue;
          log.push(`tool → ${block.name} ${clip(JSON.stringify(block.input), 300)}`);
          const outcome = await box.invoke(block.name, block.input as Record<string, unknown>);
          log.push(`tool ← ${outcome.isError ? "error " : ""}${clip(outcome.text, 300)}`);
          results.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: clip(outcome.text || "(empty result)", MAX_RESULT_CHARS),
            is_error: outcome.isError,
          });
        }
        messages.push({ role: "user", content: results });
      }
      if (hop === MAX_HOPS) stopReason = "tool_limit";
      const price = CLAUDE_PRICES[options.model];
      const costUsd = price
        ? (usage.inputTokens * price.input +
            usage.outputTokens * price.output +
            (usage.cacheReadTokens ?? 0) * price.cacheRead +
            (usage.cacheWriteTokens ?? 0) * price.input * 1.25) /
          1_000_000
        : undefined;
      return { text: texts.join("\n"), usage, costUsd, stopReason, transcript: log.join("\n") };
    },
  };
}
