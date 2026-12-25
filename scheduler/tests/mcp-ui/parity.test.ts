import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Feature } from "@prisma/client";

import type { WorkspaceSection } from "@/components/visual/navigation";
import { editorContentSchema } from "@/lib/mcp/extensions/contracts";
import { createPostSchema, updatePostSchema } from "@/lib/validations/posts";

// These lists fail when the web app gains something the MCP App does not know about.
// Support it in mcp-ui, or write down why it stays on the web.
const root = path.resolve(__dirname, "../..");

/** Where the MCP App's personal editor keeps each field of the web composer's save request. */
const EDITOR_FIELDS: Record<string, { field: string } | { reason: string }> = {
  message: { field: "message" },
  accountIds: { field: "accountIds" },
  media: { field: "media" },
  thread: { field: "thread" },
  accountOptions: { field: "accountOptions" },
  accountOverrides: { field: "accountOverrides" },
  quotePostId: { field: "quotePostId" },
  repost: { field: "repost" },
  firstComment: { field: "firstComment" },
  utm: { field: "utm" },
  categoryId: { field: "categoryId" },
  scheduledFor: { field: "plannedSchedule" },
  timeZone: { field: "plannedSchedule" },
  accountSchedules: { field: "platformTimes" },
  repeatRule: { field: "repeat" },
  repeatDates: { field: "repeat" },
  postingMode: { reason: "The mode of commit_post_editor_session" },
  imageFit: { reason: "Reviewed with validate_post_editor_session before it is applied" },
  expectedUpdatedAt: { reason: "The session records which version it started from" },
  recycledFromId: { reason: "Recycling starts from a published post, which the MCP App opens on the web" },
  idempotencyKey: { reason: "Derived from the editor session" },
};

/** The gates in mcp-ui that read each feature, or why there is none. */
const FEATURES: Record<Feature, true | string> = {
  MEDIA: true,
  IMAGE_FITTING: true,
  POST_ANALYTICS: true,
  SOCIAL_INBOX: true,
  TEAM_WORKSPACES: true,
  VIDEO_EDITOR: true,
  BIGBANG: true,
  INSTAGRAM_ADVANCED: true,
  ENGAGEMENT_ADVANCED: "The server decides per connection and leaves gated options out of its answers",
  PLUGIN_EXTENSIONS: "The server does not offer the MCP App without it",
  FEED: "A web-only pilot granted per person",
};

const SECTIONS: Record<WorkspaceSection, string> = {
  posts: "shown",
  analytics: "shown",
  inbox: "shown",
  accounts: "shown",
  media: "opens the web library, whose files need a browser session",
  feed: "a web-only pilot granted per person",
};

describe("MCP App parity", () => {
  it.each(Object.keys({ ...createPostSchema.shape, ...updatePostSchema.shape }))(
    "the personal editor accounts for the composer field %s",
    (name) => {
      const handled = EDITOR_FIELDS[name];
      expect(handled).toBeDefined();
      if ("field" in handled) expect(editorContentSchema.shape).toHaveProperty(handled.field);
    },
  );

  it("decides on every feature", () => {
    const files = readdirSync(path.join(root, "mcp-ui/extensions")).filter((file) => /\.tsx?$/.test(file));
    const source = files.map((file) => readFileSync(path.join(root, "mcp-ui/extensions", file), "utf8")).join("\n");
    expect(Object.keys(FEATURES).sort()).toEqual(Object.keys(Feature).sort());
    for (const [feature, handling] of Object.entries(FEATURES))
      expect([feature, source.includes(`hasFeature(Feature.${feature})`)]).toEqual([feature, handling === true]);
  });

  it("decides on every workspace section", () => {
    const navigation = readFileSync(path.join(root, "components/visual/navigation.tsx"), "utf8");
    const declared = /export type WorkspaceSection = ([^;]+);/.exec(navigation)![1].match(/\w+/g)!;
    expect(Object.keys(SECTIONS).sort()).toEqual([...declared].sort());
  });
});

describe("endpoint coverage", () => {
  const run = (code: string) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, encoding: "utf8", stdio: "pipe" });

  it("reduces the ways shared code writes a URL to one endpoint", () => {
    const source =
      'fetch("/api/v1/accounts"); fetch(`/api/v1/accounts/${id}/boards${scope}`); fetch(`/api/v1/categories/${id}?x=1`)';
    const output = run(
      `import { apiEndpoints } from "./scripts/mcp-api-coverage.mjs"; console.log(JSON.stringify(apiEndpoints(${JSON.stringify(source)})))`,
    );
    expect(JSON.parse(output)).toEqual(["/api/v1/accounts", "/api/v1/accounts/:id/boards", "/api/v1/categories/:id"]);
  });

  it("rejects bundled code that calls an endpoint nobody decided on", () => {
    // The web navigation polls the Feed pilot, which the MCP App does not have.
    const check = (file: string) =>
      run(
        `import { checkApiCoverage } from "./scripts/mcp-api-coverage.mjs"; await checkApiCoverage(process.cwd(), [${JSON.stringify(file)}])`,
      );
    expect(() => check("hooks/use-scheduling.ts")).not.toThrow();
    expect(() => check("components/navbar.tsx")).toThrow("/api/feed/unread");
  });
});
