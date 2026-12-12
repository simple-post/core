import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { collectPostInput } from "../../src/lib/post/input.js";
it("can connect GitHub and compose a local post", async () => {
  expect(getAuthProvider("github").platform).toBe("github");
  const result = await collectPostInput(
    { account: ["github:main"], text: "Some community news", "github-title": "Our announcement" },
    {} as never,
    { accounts: [] },
  );
  expect(result.post.platforms).toEqual(["github"]);
  expect(result.post.options?.github?.title).toEqual("Our announcement");
});
