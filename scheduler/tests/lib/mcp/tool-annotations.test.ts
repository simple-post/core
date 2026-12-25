import { readFileSync } from "node:fs";
import path from "node:path";

import { EXTENSION_TOOL_ANNOTATIONS } from "@/lib/mcp/extensions/tool-annotations";
import { MCP_TOOL_ANNOTATIONS, MCP_TOOL_HINT_KEYS, type McpToolHintKey } from "@/lib/mcp/tool-annotations";

const JUSTIFICATION_KEYS: Record<McpToolHintKey, string> = {
  readOnlyHint: "read_only_justification",
  destructiveHint: "destructive_justification",
  idempotentHint: "idempotent_justification",
  openWorldHint: "open_world_justification",
};

type SubmissionTool = {
  annotations?: Record<string, unknown>;
  justifications?: Record<string, unknown>;
};

type SubmissionCase = {
  description: string;
  expected_output: string;
  user_prompt: string;
  file_attachment_urls: string[] | null;
  tools_triggered: string | null;
};

type Submission = {
  tools: Record<string, SubmissionTool>;
  test_cases: SubmissionCase[];
  negative_test_cases: SubmissionCase[];
};

function readSubmission(): Submission {
  const submissionPath = path.resolve(__dirname, "../../../chatgpt-app-submission.json");
  return JSON.parse(readFileSync(submissionPath, "utf8")) as Submission;
}

function parseTriggeredTools(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((tool) => tool.trim())
    .filter(Boolean);
}

describe("ChatGPT app submission metadata", () => {
  const submission = readSubmission();
  const allToolAnnotations = { ...MCP_TOOL_ANNOTATIONS, ...EXTENSION_TOOL_ANNOTATIONS };
  const knownToolNames = Object.keys(allToolAnnotations) as Array<keyof typeof allToolAnnotations>;
  const knownToolNameStrings = knownToolNames.map(String);

  it("keeps submitted tool annotations in sync with their MCP descriptors", () => {
    // The hosted connector publishes a separate catalog. Server-only additions
    // are exercised by protocol tests and enter this snapshot on submission.
    const pendingSubmission = new Set([
      "reply_to_post",
      "refresh_analytics",
      "open_video_editor",
      "read_post_video_photo",
      "prepare_post_video_depth",
      "prepare_post_video_upload",
      "whats_new",
      "submit_feedback",
      "lookup_mention_candidates",
    ]);
    const submittedToolNames = knownToolNames.filter((name) => !pendingSubmission.has(name));
    expect(Object.keys(submission.tools).sort()).toEqual([...submittedToolNames].sort());

    for (const toolName of submittedToolNames) {
      const submittedTool = submission.tools[toolName];
      expect(submittedTool).toBeDefined();

      for (const hintKey of MCP_TOOL_HINT_KEYS) {
        expect(submittedTool.annotations?.[hintKey]).toBe(allToolAnnotations[toolName][hintKey]);
        expect(typeof submittedTool.annotations?.[hintKey]).toBe("boolean");

        const justification = submittedTool.justifications?.[JUSTIFICATION_KEYS[hintKey]];
        expect(typeof justification).toBe("string");
        expect((justification as string).length).toBeGreaterThan(24);
      }
    }
  });

  it("marks full working-copy replacement as destructive even before committing a post", () => {
    expect(EXTENSION_TOOL_ANNOTATIONS.update_post_editor_session).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
      idempotentHint: false,
    });
  });

  it("keeps submitted test cases self-contained and tied to registered tools", () => {
    expect(submission.test_cases).toHaveLength(5);

    for (const testCase of submission.test_cases) {
      const triggeredTools = parseTriggeredTools(testCase.tools_triggered);
      expect(triggeredTools.length).toBeGreaterThan(0);
      for (const tool of triggeredTools) {
        expect(knownToolNameStrings).toContain(tool);
      }

      expect(testCase.user_prompt).not.toMatch(/@clompton|edmundclompton|edmund\.clompton@gmail\.com/i);
      expect(testCase.description.length).toBeGreaterThan(24);
      expect(testCase.expected_output.length).toBeGreaterThan(24);
      expect(testCase.expected_output.length).toBeLessThanOrEqual(4000);
    }

    const createCases = submission.test_cases.filter((testCase) =>
      parseTriggeredTools(testCase.tools_triggered).includes("create_post"),
    );
    for (const testCase of createCases) {
      expect(testCase.user_prompt).toMatch(/connected X account only/i);
      expect(testCase.user_prompt).toMatch(/current Unix timestamp in seconds/i);
      expect(testCase.user_prompt).toMatch(/save a draft/i);
    }

    const uploadCase = submission.test_cases.find((testCase) =>
      parseTriggeredTools(testCase.tools_triggered).includes("upload_media"),
    );
    if (uploadCase) {
      expect(uploadCase.file_attachment_urls?.length).toBeGreaterThan(0);
    }

    expect(submission.negative_test_cases).toHaveLength(3);

    for (const testCase of submission.negative_test_cases) {
      expect(testCase.tools_triggered).toBeNull();
    }
  });

  it("uses portable MCP tool names and complete human-facing metadata", () => {
    for (const [toolName, annotations] of Object.entries(MCP_TOOL_ANNOTATIONS)) {
      expect(toolName).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(toolName.length).toBeLessThanOrEqual(64);
      expect(annotations.title.trim().length).toBeGreaterThan(0);
    }

    expect(knownToolNameStrings.filter((toolName) => toolName.startsWith("show_")).sort()).toEqual([
      "show_post_preview",
      "show_schedule",
    ]);
  });
});
