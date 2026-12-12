import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { collectPostInput } from "../../src/lib/post/input.js";
it("can connect Discord and compose a local post", async () => {
  expect(getAuthProvider("discord").platform).toBe("discord");
  const result = await collectPostInput({ account: ["discord:main"], text: "Some community news" }, {} as never, {
    accounts: [],
  });
  expect(result.post.platforms).toEqual(["discord"]);
});
