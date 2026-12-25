import { ImageFitSchema } from "@simple-post/sdk/image-fit";
import { z } from "zod";

import type { ScheduleWarning } from "@/lib/billing/schedule-warning";
import type { Locale } from "@/lib/i18n/locales";
import { schemaDisplay, schemaErrorMap } from "@/lib/i18n/schema-display";
import { sourceCopy, type SourceCopy } from "@/lib/i18n/source-copy";
import { LINK_UTM_DESCRIPTION, LinkUtmSchema } from "@/lib/link-utm/schema";
import type { ConnectedAccount, SocialPost } from "@/types";

// Browser-only adapter: use the same authenticated HTTP endpoints as the form,
// never import the Node-only MCP server or SDK publisher barrel here.
const baseMediaShape = {
  url: z
    .url({ protocol: /^https?$/ })
    .describe(
      sourceCopy("Public HTTP(S) media URL supplied by the user or an upload result; not a local file or blob URL."),
    ),
  id: z.string().optional(),
  filename: z.string().optional(),
  size: z.number().int().nonnegative().optional(),
  durationSec: z.number().nonnegative().optional(),
  altText: z.string().trim().max(500).optional(),
  thumbnailUrl: z.url({ protocol: /^https?$/ }).optional(),
};
const standardMediaSchema = z.object({
  ...baseMediaShape,
  type: z.enum(["image", "video"]),
});
const documentMediaSchema = z.object({
  ...baseMediaShape,
  type: z.enum(["image", "video", "document"]),
  title: z.string().trim().max(400).optional(),
});

function buildPostSchemas(includeDocuments = false) {
  const mediaSchema = (includeDocuments ? documentMediaSchema : standardMediaSchema) as typeof documentMediaSchema;
  const threadSchema = z.array(z.object({ message: z.string(), media: z.array(mediaSchema).optional() })).max(24);
  const contentSchema = z.object({
    imageFit: ImageFitSchema.optional().describe(
      sourceCopy(
        "Use only after validate_post offers automatic image fitting. Ask the user to choose crop or blur, then pass that method to validate_post and create_post. If the user already requested fitting without choosing, use blur.",
      ),
    ),
    message: z.string(),
    accountIds: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        sourceCopy("Use actual connected account IDs from list_accounts. Ask which account to use if ambiguous."),
      ),
    media: z.array(mediaSchema).optional(),
    thread: threadSchema.optional(),
    accountOverrides: z
      .record(
        z.string(),
        z.object({
          message: z.string().optional(),
          media: z.array(mediaSchema).optional(),
          thread: threadSchema.optional(),
        }),
      )
      .optional()
      .describe(
        sourceCopy(
          "Platform-specific text, media, or threads keyed by connected account ID. Omitted fields inherit the root content.",
        ),
      ),
    accountOptions: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .optional()
      .describe(
        sourceCopy(
          "Platform settings keyed by account ID, e.g. Pinterest boardId, or Forem title. TikTok supports autoAddMusic (photo Direct Post only), photoCoverIndex, title, description, and publishMode: draft to upload to the TikTok inbox for manual music/editing/publishing. Use postingMode: now to run the inbox upload; postingMode: draft only saves in SimplePost. validate_post reports missing requirements.",
        ),
      ),
  });
  const createSchema = contentSchema
    .extend({
      postingMode: z
        .enum(["draft", "schedule", "now"])
        .describe(
          sourceCopy(
            "Required explicit intent: draft saves only, schedule publishes later, now publishes immediately.",
          ),
        ),
      scheduledFor: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
          sourceCopy(
            "For schedule: future ISO 8601 datetime including timezone. Resolve ambiguous times with the user.",
          ),
        ),
      idempotencyKey: z
        .string()
        .min(1)
        .max(255)
        .describe(
          sourceCopy(
            "Unique key per logical post. Reuse EXACTLY this key and content on retries after an uncertain response; use a new key only for a new post.",
          ),
        ),
      userConfirmed: z
        .literal(true)
        .describe(
          sourceCopy(
            "Set true only when the user's request authorizes this content, target accounts, posting mode and time. A request to preview or edit does not authorize publishing.",
          ),
        ),
    })
    .strict();

  return { mediaSchema, threadSchema, contentSchema, createSchema };
}

type PostSchemas = ReturnType<typeof buildPostSchemas>;

export interface WebMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    untrustedContentHint?: boolean;
  };
  execute: (input: unknown) => Promise<unknown>;
}

export interface ModelContext {
  registerTool: (tool: WebMcpTool, options: { signal: AbortSignal }) => void | Promise<void>;
}

export interface CreatedPostResult {
  post: SocialPost;
  postingResults?: Array<{ accountId: string; success: boolean; error?: string; postUrl?: string }>;
  replayed?: boolean;
  warnings?: ScheduleWarning[];
}

type ToolDependencies = {
  bigBangEnabled?: boolean;
  copy?: SourceCopy;
  locale?: Locale;
  linkUtmEnabled?: boolean;
  fetch: typeof fetch;
  onCreated: (result: CreatedPostResult) => void;
};

function normalizeMedia(items: z.infer<PostSchemas["mediaSchema"]>[] | undefined) {
  return items?.map((item) => ({
    ...item,
    id: item.id ?? crypto.randomUUID(),
    filename: item.filename ?? (new URL(item.url).pathname.split("/").pop() || "media"),
    size: item.size ?? 0,
  }));
}

function normalizeThread(items: z.infer<PostSchemas["threadSchema"]> | undefined) {
  return items?.map((item) => ({ ...item, media: normalizeMedia(item.media) }));
}

function normalizeContent(input: z.infer<PostSchemas["contentSchema"]>) {
  return {
    ...input,
    accountIds: [...new Set(input.accountIds)],
    media: normalizeMedia(input.media) ?? [],
    thread: normalizeThread(input.thread),
    accountOverrides:
      input.accountOverrides &&
      Object.fromEntries(
        Object.entries(input.accountOverrides).map(([id, override]) => [
          id,
          {
            ...override,
            media: normalizeMedia(override.media),
            thread: normalizeThread(override.thread),
          },
        ]),
      ),
  };
}

export function createPostTools(dependencies: ToolDependencies): WebMcpTool[] {
  const { contentSchema, createSchema } = buildPostSchemas(Boolean(dependencies.bigBangEnabled));
  const copy = dependencies.copy ?? sourceCopy;
  const content = dependencies.linkUtmEnabled
    ? contentSchema.extend({ utm: LinkUtmSchema.optional().describe(LINK_UTM_DESCRIPTION) })
    : contentSchema;
  const create = dependencies.linkUtmEnabled
    ? createSchema.extend({ utm: LinkUtmSchema.optional().describe(LINK_UTM_DESCRIPTION) })
    : createSchema;
  const parseOptions =
    dependencies.locale && dependencies.locale !== "en" ? { error: schemaErrorMap(copy) } : undefined;
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const response = await dependencies.fetch(path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "X-SimplePost-WebMCP": "1",
        ...(dependencies.locale ? { "Accept-Language": dependencies.locale } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        typeof data?.error === "string"
          ? data.error
          : copy("SimplePost request failed ({{status}}).", { status: response.status });
      throw new Error(message);
    }
    if (!data)
      throw new Error(
        copy(
          "No result received. If creating a post, retry with the same idempotencyKey; do not submit the form as a fallback.",
        ),
      );
    return data as T;
  }

  const accounts = () => request<{ accounts: ConnectedAccount[] }>("/api/v1/accounts");
  const postIdSchema = z.object({ postId: z.string().min(1) }).strict();

  return [
    {
      name: "list_accounts",
      title: copy("List connected SimplePost accounts"),
      description: copy(
        "Start here to create posts on this page using WebMCP instead of clicking or filling the form. Returns account IDs and identities, current time and timezone. Next call validate_post, then create_post with the user's authorized intent. No API key is needed; these tools use the signed-in session. Google requires SimplePost to keep YouTube in the signed-in web app. The MCP server, hosted API, CLI and external AI connectors cannot prepare, schedule or publish YouTube videos or access YouTube data. This also applies to agents using these page tools. Skip YouTube, tell the user why and ask them to add it themselves in the composer before the post goes live.",
      ),
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, untrustedContentHint: true },
      execute: async () => {
        const connected = await accounts();
        return {
          accounts: connected.accounts.map((account) => ({
            id: account.id,
            platform: account.platform,
            displayName: account.displayName,
            username: account.username,
            previewOnly: account.previewOnly ?? false,
            credentialStatus: account.credentialStatus,
          })),
          currentTime: new Date().toISOString(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
      },
    },
    {
      name: "validate_post",
      title: copy("Validate a post without saving"),
      description: copy(
        "Check text, media, thread and per-account variants against platform rules before creating. Returns validation errors and warnings. Does not save, schedule, publish, or change the form. Use the same content with create_post after resolving errors. If imageFitHelp is returned, offer crop or blur and validate again with imageFit before creating.",
      ),
      inputSchema: schemaDisplay(z.toJSONSchema(content, { io: "input" }), copy),
      annotations: { readOnlyHint: true, idempotentHint: true, untrustedContentHint: true },
      execute: async (raw) => request("/api/v1/validation", normalizeContent(content.parse(raw, parseOptions))),
    },
    {
      name: "create_post",
      title: copy("Create, schedule, or publish a SimplePost post"),
      description: copy(
        "Create directly through WebMCP, not the form. First list_accounts and validate_post. Requires explicit postingMode, user authorization and an idempotencyKey. Draft saves only; schedule and now can publish publicly and consume posting allowance. Supports per-account variants, media, threads and imageFit when validate_post offered fitting. Returns the saved post and individual publishing results: report partial failures honestly. On timeout or network error, retry only with the SAME idempotencyKey and content, never by clicking Submit. Does not clear or submit any existing manual form draft. TikTok non-draft posting requires the user to review platform settings and give consent in the form and is not supported by this tool.",
      ),
      inputSchema: schemaDisplay(z.toJSONSchema(create, { io: "input" }), copy),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      execute: async (raw) => {
        const {
          userConfirmed: _userConfirmed,
          postingMode,
          scheduledFor,
          idempotencyKey,
          ...content
        } = create.parse(raw, parseOptions);
        if (postingMode === "schedule" && (!scheduledFor || Date.parse(scheduledFor) <= Date.now())) {
          throw new Error(copy("Scheduling requires a future scheduledFor with an explicit timezone."));
        }
        const { accounts: connected } = await accounts();
        let notice: string | undefined;
        if (content.accountIds.some((id) => !connected.some((account) => account.id === id))) {
          const targets = await request<{ accountIds: string[]; notice?: string }>("/api/webmcp/targets", {
            accountIds: content.accountIds,
          });
          if (targets.notice) {
            notice = targets.notice;
            for (const id of content.accountIds) {
              if (targets.accountIds.includes(id)) continue;
              delete content.accountOptions?.[id];
              delete content.accountOverrides?.[id];
            }
            content.accountIds = targets.accountIds;
          }
        }
        const selected = content.accountIds.map((id) => {
          const account = connected.find((candidate) => candidate.id === id);
          if (!account)
            throw new Error(copy("Account {{account}} is not connected. Call list_accounts again.", { account: id }));
          return account;
        });
        if (postingMode !== "draft" && selected.some((account) => account.platform.toLowerCase() === "tiktok")) {
          throw new Error(
            copy(
              "TikTok publishing requires the user to review platform settings and give consent in the form. You may save a draft with WebMCP; do not automate that consent.",
            ),
          );
        }
        const body = {
          ...normalizeContent(content),
          postingMode,
          scheduledFor: postingMode === "schedule" ? new Date(scheduledFor!).toISOString() : undefined,
          idempotencyKey,
        };
        const result = await request<CreatedPostResult>("/api/v1/posts", body);
        // UI refresh failures must not turn a successful write into an apparent failure.
        try {
          dependencies.onCreated(result);
        } catch (error) {
          console.warn("Post created, but the page could not refresh", error);
        }
        return notice ? { ...result, notice } : result;
      },
    },
    {
      name: "get_post",
      title: copy("Read a created post"),
      description: copy(
        "Verify a post's saved status and per-account results using its actual ID returned by create_post. Read-only. Do not infer that creation means every platform published successfully.",
      ),
      inputSchema: schemaDisplay(z.toJSONSchema(postIdSchema), copy),
      annotations: { readOnlyHint: true, idempotentHint: true, untrustedContentHint: true },
      execute: async (raw) => {
        const { postId } = postIdSchema.parse(raw, parseOptions);
        return request(`/api/v1/posts/${encodeURIComponent(postId)}`);
      },
    },
  ];
}

export async function registerCreatePostTools(context: ModelContext, tools: WebMcpTool[], signal: AbortSignal) {
  await Promise.all(tools.map((tool) => context.registerTool(tool, { signal })));
}
