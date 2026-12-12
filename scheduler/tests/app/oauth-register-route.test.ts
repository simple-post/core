import { NextRequest } from "next/server";

import { POST } from "@/app/api/oauth/register/route";
import { createLogger } from "@/lib/logger";
import { registerClient } from "@/lib/mcp/oauth";

jest.mock("@/lib/logger", () => ({
  createLogger: jest.fn(() => ({ error: jest.fn() })),
  serializeError: jest.fn(),
}));
jest.mock("@/lib/mcp/oauth", () => ({ registerClient: jest.fn() }));

const logger = jest.mocked(createLogger).mock.results[0].value;
const metadata = {
  client_name: "Example",
  redirect_uris: ["https://example.test/callback"],
  token_endpoint_auth_method: "none",
};

function register(body: string) {
  return POST(
    new NextRequest("https://app.example.test/oauth/register", {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

it.each(["", "{", "null", "[]", "false", '"not metadata"'])(
  "rejects malformed or non-object registration %j",
  async (body) => {
    const response = await register(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_client_metadata",
      error_description: "Invalid request",
    });
    expect(registerClient).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  },
);

it("keeps the existing validation of an object without callback URLs", async () => {
  const response = await register("{}");
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error_description: "redirect_uris is required" });
  expect(registerClient).not.toHaveBeenCalled();
});

it("registers valid public clients", async () => {
  jest.mocked(registerClient).mockResolvedValueOnce({ clientId: "test-client", tokenEndpointAuthMethod: "none" });
  const response = await register(JSON.stringify(metadata));
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ client_id: "test-client", ...metadata });
});

it("reports internal failures without returning their details", async () => {
  jest.mocked(registerClient).mockRejectedValueOnce(new Error("private diagnostic"));
  const response = await register(JSON.stringify(metadata));
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ error: "server_error", error_description: "Internal server error" });
  expect(logger.error).toHaveBeenCalledTimes(1);
});
