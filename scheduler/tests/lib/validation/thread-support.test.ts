import { validatePostContent } from "@/lib/validation/post-content-validation";

const run = (platforms: string[]) =>
  validatePostContent({
    accounts: platforms.map((platform) => ({ id: platform, platform })),
    content: "First post",
    thread: [{ content: "Second post" }],
    media: [],
  } as unknown as Parameters<typeof validatePostContent>[0]);
const warnings = (result: ReturnType<typeof run>) =>
  result.results.flatMap((row) => row.warnings.map((issue) => `${row.accountId}:${issue.code}`));

describe("threads on platforms without thread support", () => {
  it("warns about the platforms that post only the first item", () => {
    expect(warnings(run(["x", "facebook"]))).toContain("facebook:thread_not_supported");
  });

  it("does not promise a first post when the thread is blocked everywhere", () => {
    const result = run(["facebook"]);
    expect(warnings(result)).not.toContain("facebook:thread_not_supported");
    expect(JSON.stringify(result.summary)).toMatch(/thread/i);
  });
});
