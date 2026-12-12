import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { collectPostInput } from "../../src/lib/post/input.js";
it("can connect Discourse and compose a local post", async () => {
  expect(getAuthProvider("discourse").platform).toBe("discourse");
  const result = await collectPostInput(
    { account: ["discourse:main"], text: "Some community news", "discourse-title": "Our announcement" },
    {} as never,
    { accounts: [] },
  );
  expect(result.post.platforms).toEqual(["discourse"]);
  expect(result.post.options?.discourse?.title).toEqual("Our announcement");
});
