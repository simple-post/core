import { z } from "zod";

import { MCP_ERROR_INSTRUCTIONS } from "@/lib/mcp/tool-errors";
import { listAccountsOutputSchema, listAccountsSchema } from "@/lib/mcp/tools/accounts";
import {
  getAccountAnalyticsSchema,
  getAnalyticsSummarySchema,
  getPostAnalyticsSchema,
  listPostAnalyticsSchema,
} from "@/lib/mcp/tools/analytics";
import { UPLOAD_MEDIA_DESCRIPTION, uploadMediaSchema } from "@/lib/mcp/tools/media";
import { toMediaFiles } from "@/lib/mcp/tools/media-schema";
import { lookupMentionCandidatesSchema } from "@/lib/mcp/tools/mention-candidates";
import { showPostPreviewOutputSchema, showPostPreviewSchema } from "@/lib/mcp/tools/post-preview-ui";
import {
  createPostSchema,
  discardScheduledPostSchema,
  inspectPostsSchema,
  previewPostOutputSchema,
  previewPostSchema,
  updateScheduledPostSchema,
} from "@/lib/mcp/tools/posts";
import { showScheduleOutputSchema, showScheduleSchema } from "@/lib/mcp/tools/schedule";
import { getTikTokCreatorInfoSchema } from "@/lib/mcp/tools/tiktok";
import { validatePostOutputSchema, validatePostSchema } from "@/lib/mcp/tools/validation";

type JsonSchemaObject = {
  additionalProperties?: JsonSchemaObject | boolean;
  default?: unknown;
  description?: string;
  anyOf?: JsonSchemaObject[];
  enum?: string[];
  items?: JsonSchemaObject;
  properties?: Record<string, JsonSchemaObject>;
  required?: string[];
  $ref?: string;
  type?: string | string[];
};

const TOOL_INPUT_SCHEMAS = {
  list_accounts: listAccountsSchema,
  lookup_mention_candidates: lookupMentionCandidatesSchema,
  get_tiktok_creator_info: getTikTokCreatorInfoSchema,
  upload_media: uploadMediaSchema,
  validate_post: validatePostSchema,
  preview_post: previewPostSchema,
  show_post_preview: showPostPreviewSchema,
  create_post: createPostSchema,
  inspect_posts: inspectPostsSchema,
  get_schedule: showScheduleSchema,
  get_analytics_summary: getAnalyticsSummarySchema,
  list_post_analytics: listPostAnalyticsSchema,
  get_post_analytics: getPostAnalyticsSchema,
  get_account_analytics: getAccountAnalyticsSchema,
  show_schedule: showScheduleSchema,
  update_scheduled_post: updateScheduledPostSchema,
  discard_scheduled_post: discardScheduledPostSchema,
};

const THREAD_INPUT_SCHEMAS = {
  validate_post: validatePostSchema,
  preview_post: previewPostSchema,
  show_post_preview: showPostPreviewSchema,
  create_post: createPostSchema,
  update_scheduled_post: updateScheduledPostSchema,
};

const ROOT_MEDIA_INPUT_SCHEMAS = {
  validate_post: validatePostSchema,
  preview_post: previewPostSchema,
  show_post_preview: showPostPreviewSchema,
  create_post: createPostSchema,
  update_scheduled_post: updateScheduledPostSchema,
};

function toInputJsonSchema(schema: z.ZodType): JsonSchemaObject {
  return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchemaObject;
}

function findArraySchema(schema: JsonSchemaObject): JsonSchemaObject {
  if (schema.type === "array" || (Array.isArray(schema.type) && schema.type.includes("array"))) return schema;
  const nestedArray = schema.anyOf
    ?.map((candidate) => {
      try {
        return findArraySchema(candidate);
      } catch {
        return undefined;
      }
    })
    .find((candidate) => candidate?.type === "array");
  if (!nestedArray) throw new Error("Expected an array schema");
  return nestedArray;
}

function collectOpaqueArrays(schema: JsonSchemaObject, path: string, issues: string[]): void {
  if (schema.type === "array") {
    if (!schema.items) {
      issues.push(`${path}: array without items`);
    } else if (schema.items.$ref) {
      issues.push(`${path}: array items use $ref ${schema.items.$ref}`);
    }
  }

  if (schema.anyOf) {
    schema.anyOf.forEach((child, index) => collectOpaqueArrays(child, `${path}.anyOf[${index}]`, issues));
  }

  if (schema.items) {
    collectOpaqueArrays(schema.items, `${path}[]`, issues);
  }

  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    collectOpaqueArrays(child, `${path}.${key}`, issues);
  }
}

function assertMediaItems(schema: JsonSchemaObject): void {
  const mediaArray = findArraySchema(schema);
  const mediaItem = mediaArray.items;
  expect(mediaItem?.type).toBe("object");
  expect(mediaItem?.required).toEqual(expect.arrayContaining(["type", "url"]));
  expect(mediaItem?.properties?.type.enum).toEqual(["image", "video"]);
  expect(mediaItem?.properties?.title).toBeUndefined();
  expect(mediaItem?.properties?.url.type).toBe("string");
  expect(mediaItem?.properties?.filename?.type).toBe("string");
  expect(mediaItem?.properties?.size?.type).toBe("integer");
  expect(mediaItem?.properties?.durationSec?.type).toBe("number");
}

function assertThreadSegments(schema: JsonSchemaObject): void {
  const threadSchema = schema.properties?.thread;
  expect(threadSchema).toBeDefined();

  const threadArray = findArraySchema(threadSchema!);
  const segmentSchema = threadArray.items;
  expect(segmentSchema?.type).toBe("object");
  expect(segmentSchema?.required).toEqual(expect.arrayContaining(["message"]));
  expect(segmentSchema?.properties?.message?.type).toBe("string");
  expect(segmentSchema?.required).not.toContain("media");
  assertMediaItems(segmentSchema!.properties!.media);
}

describe("MCP tool JSON schemas", () => {
  it("tells the model how to follow structured retry guidance", () => {
    expect(MCP_ERROR_INSTRUCTIONS).toContain("SIMPLEPOST_ERROR");
    expect(MCP_ERROR_INSTRUCTIONS).toContain("retry_same");
    expect(MCP_ERROR_INSTRUCTIONS).toContain("maxAutomaticRetries");
    expect(MCP_ERROR_INSTRUCTIONS).toContain("supportId");
  });

  it("routes URLs normally and only accepts registered current-chat file parameters", () => {
    const schema = toInputJsonSchema(uploadMediaSchema);
    expect(schema.required ?? []).not.toContain("file");
    expect(schema.required ?? []).not.toContain("url");
    expect(schema.properties?.file.description).toContain("current chat client");
    expect(schema.properties?.file.description).toContain("never construct");
    expect(UPLOAD_MEDIA_DESCRIPTION).toContain("exactly one of url or file");
    expect(UPLOAD_MEDIA_DESCRIPTION).toContain("Never construct, copy, or reuse a file reference");
    expect(UPLOAD_MEDIA_DESCRIPTION).toContain("retry once with url and omit file");
    expect(UPLOAD_MEDIA_DESCRIPTION).toContain("do not retry the same reference");
  });

  it("preserves Bluesky video metadata through every posting tool schema", () => {
    for (const schema of [createPostSchema, previewPostSchema, validatePostSchema, updateScheduledPostSchema]) {
      const input = schema.parse({
        postId: "post-1",
        message: "Demo",
        accountIds: ["bluesky-account"],
        media: [
          { type: "video", url: "https://cdn.example.com/demo.mp4", filename: "demo.mp4", size: 1024, durationSec: 60 },
        ],
      });
      expect(toMediaFiles(input.media ?? undefined)[0]).toMatchObject({
        type: "video",
        url: "https://cdn.example.com/demo.mp4",
        size: 1024,
        durationSec: 60,
      });
    }
  });
  it("does not expose opaque array arguments", () => {
    const issues: string[] = [];

    for (const [toolName, schema] of Object.entries(TOOL_INPUT_SCHEMAS)) {
      collectOpaqueArrays(toInputJsonSchema(schema), toolName, issues);
    }

    expect(issues).toEqual([]);
  });

  it("exposes TikTok privacy overrides without applying a TikTok default to other platforms", () => {
    for (const schema of [createPostSchema, previewPostSchema, validatePostSchema, updateScheduledPostSchema]) {
      const options = toInputJsonSchema(schema).properties?.accountOptions;
      const account = options?.additionalProperties as JsonSchemaObject;
      expect(account?.properties?.autoAddMusic?.type).toBe("boolean");
      expect(account?.properties?.title?.type).toBe("string");
      expect(account?.properties?.description?.type).toBe("string");
      expect(account?.properties?.photoCoverIndex?.type).toBe("integer");
      expect(account?.properties?.privacyLevel?.enum).toEqual([
        "PUBLIC_TO_EVERYONE",
        "MUTUAL_FOLLOW_FRIENDS",
        "FOLLOWER_OF_CREATOR",
        "SELF_ONLY",
      ]);
      expect(account?.properties?.privacyLevel?.default).toBeUndefined();
    }
  });

  it("describes root media items wherever root media input is accepted", () => {
    for (const schema of Object.values(ROOT_MEDIA_INPUT_SCHEMAS)) {
      const mediaSchema = toInputJsonSchema(schema).properties?.media;
      expect(mediaSchema).toBeDefined();
      assertMediaItems(mediaSchema!);
    }
  });

  it("describes media items inline on each thread segment", () => {
    for (const schema of Object.values(THREAD_INPUT_SCHEMAS)) {
      assertThreadSegments(toInputJsonSchema(schema));
    }
  });

  it("preserves upload metadata for platform file-size validation", () => {
    expect(
      toMediaFiles([
        {
          type: "image",
          url: "https://files.simplepost.social/uploads/user/image.png",
          filename: "image.png",
          size: 8_450_653,
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        type: "image",
        filename: "image.png",
        size: 8_450_653,
      }),
    ]);
  });

  it("exposes SimplePost quote references on create, preview, and scheduled updates", () => {
    expect(toInputJsonSchema(createPostSchema).properties?.quotePostId?.type).toBe("string");
    expect(toInputJsonSchema(previewPostSchema).properties?.quotePostId?.type).toBe("string");
    expect(toInputJsonSchema(updateScheduledPostSchema).properties?.quotePostId).toBeDefined();
  });

  it("accepts the account identity returned by validation and preview tools", () => {
    const account = {
      accountId: "account-1",
      platform: "x",
      username: "clompton",
      displayName: "Clompton",
      profilePicture: null,
    };
    const validation = {
      kind: "validation" as const,
      message: "Shipping the new release notes today.",
      mediaCount: 0,
      isValid: true,
      platforms: ["x"],
      accounts: [
        {
          ...account,
          isValid: true,
          errors: [],
          warnings: [],
        },
      ],
      summary: {
        accountCount: 1,
        mediaCount: 0,
        errorCount: 0,
        warningCount: 0,
      },
    };
    const preview = {
      kind: "preview" as const,
      message: validation.message,
      postingMode: "now" as const,
      scheduledFor: null,
      firstComment: { enabled: false, text: "", delayMinutes: 0 },
      quotePostId: null,
      mediaCount: 0,
      accounts: [account],
      validation,
      summary: {
        accountCount: 1,
        mediaCount: 0,
        threadSegmentCount: 0,
        errorCount: 0,
        warningCount: 0,
      },
    };

    expect(validatePostOutputSchema.parse(validation)).toEqual(validation);
    expect(previewPostOutputSchema.parse(preview)).toEqual(preview);
  });

  it("continues to require credential health in list_accounts output", () => {
    const result = listAccountsOutputSchema.safeParse({
      kind: "accounts",
      accounts: [
        {
          accountId: "account-1",
          platform: "x",
          username: "clompton",
          displayName: "Clompton",
          profilePicture: null,
        },
      ],
      summary: {
        total: 1,
        platforms: ["x"],
      },
    });

    expect(result.success).toBe(false);
  });

  it("accepts UI payloads for schedule and platform previews", () => {
    expect(
      showScheduleOutputSchema.safeParse({
        kind: "schedule",
        view: "week",
        anchorDate: "2026-07-28",
        previousAnchorDate: "2026-07-21",
        nextAnchorDate: "2026-08-04",
        todayAnchorDate: "2026-07-28",
        timeZone: "Europe/Berlin",
        periodLabel: "Jul 27–Aug 2, 2026",
        rangeStart: "2026-07-26T22:00:00.000Z",
        rangeEnd: "2026-08-02T22:00:00.000Z",
        days: [],
        summary: {
          openSlotCount: 2,
          scheduledCount: 1,
          publishedCount: 3,
          failedCount: 1,
          pastCount: 4,
        },
      }).success,
    ).toBe(true);

    expect(
      showPostPreviewOutputSchema.safeParse({
        kind: "post_preview",
        postId: null,
        status: "preview",
        scheduledFor: null,
        message: "Shipping the new release notes today.",
        previews: [
          {
            accountId: "account-1",
            platform: "x",
            platformLabel: "X",
            accountLabel: "@clompton",
            data: {
              platform: "x",
              account: {
                id: "account-1",
                platform: "x",
                displayName: "@clompton",
                username: "clompton",
                profilePicture: null,
              },
              message: "Shipping the new release notes today.",
              media: [],
              options: {},
              thread: [],
              previewDate: "2026-07-28T12:00:00.000Z",
            },
          },
        ],
        summary: {
          accountCount: 1,
          platformCount: 1,
          mediaCount: 0,
          threadSegmentCount: 0,
        },
      }).success,
    ).toBe(true);
  });
});
