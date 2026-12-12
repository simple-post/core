import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { collectPostInput } from "../../src/lib/post/input.js";
it("can connect Matrix and compose a local post", async () => {
  expect(getAuthProvider("matrix").platform).toBe("matrix");
  const result = await collectPostInput({ account: ["matrix:main"], text: "Some community news" }, {} as never, {
    accounts: [],
  });
  expect(result.post.platforms).toEqual(["matrix"]);
});
