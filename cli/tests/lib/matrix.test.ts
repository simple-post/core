import { MatrixAuthProvider } from "../../src/lib/auth/matrix.js";
import { getAuthProvider } from "../../src/lib/auth/registry.js";
import { collectPostInput } from "../../src/lib/post/input.js";
it("can connect Matrix and compose a local post", async () => {
  expect(getAuthProvider("matrix").platform).toBe("matrix");
  const result = await collectPostInput({ account: ["matrix:main"], text: "Some community news" }, {} as never, {
    accounts: [],
  });
  expect(result.post.platforms).toEqual(["matrix"]);
});

it("never sends a token from the environment to a different homeserver or room", async () => {
  const env = process.env;
  try {
    process.env = {
      ...env,
      MATRIX_INSTANCE_URL: "https://chat.example",
      MATRIX_ROOM_ID: "!room:chat.example",
      MATRIX_ACCESS_TOKEN: "test-token",
    };
    const context = { prompt: { interactive: false } } as never;
    const auth = new MatrixAuthProvider();
    await expect(auth.login({ instanceUrl: "https://other.example" }, context)).rejects.toThrow("MATRIX_INSTANCE_URL");
    await expect(auth.login({ roomId: "!other:chat.example" }, context)).rejects.toThrow("MATRIX_ROOM_ID");
    delete process.env.MATRIX_INSTANCE_URL;
    await expect(auth.login({ instanceUrl: "https://chat.example" }, context)).rejects.toThrow("MATRIX_INSTANCE_URL");
  } finally {
    process.env = env;
  }
});
