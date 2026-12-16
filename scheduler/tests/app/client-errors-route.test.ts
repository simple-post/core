import "../hosted-origin-fixture";

import { NextRequest } from "next/server";

import { POST } from "@/app/api/internal/client-errors/route";
import { buildErrorReport } from "@/lib/error-reporting";
import { createLogger } from "@/lib/logger";
import { getSession } from "@/lib/middleware/auth";

jest.mock("@/lib/logger", () => ({
  createLogger: jest.fn(() => ({ error: jest.fn(), warn: jest.fn() })),
  serializeError: jest.fn((error: unknown) => ({ message: String(error) })),
}));
jest.mock("@/lib/middleware/auth", () => ({ getSession: jest.fn() }));

const logger = (createLogger as jest.MockedFunction<typeof createLogger>).mock.results[0]?.value as unknown as {
  error: jest.Mock;
  warn: jest.Mock;
};
const getSessionMock = getSession as jest.MockedFunction<typeof getSession>;

function request(body: unknown): NextRequest {
  return new NextRequest("https://app.simplepost.social/api/internal/client-errors", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  getSessionMock.mockResolvedValue(null);
});

it("silently discards browser extension errors", async () => {
  const response = await POST(
    request({
      level: "error",
      message: "Unhandled browser error",
      error: {
        name: "TypeError",
        message: "t is not a function",
        stack:
          "TypeError: t is not a function\n" +
          "    at t (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:17:27984)",
      },
    }),
  );

  expect(response.status).toBe(204);
  expect(getSessionMock).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
});

it("continues to log application errors", async () => {
  const response = await POST(
    request({
      level: "error",
      message: "Unhandled browser error",
      error: {
        name: "TypeError",
        message: "Failed to publish",
        stack:
          "TypeError: Failed to publish\n" +
          "    at publishPost (https://app.simplepost.social/_next/static/chunks/app.js:10:20)",
      },
    }),
  );

  expect(response.status).toBe(204);
  expect(getSessionMock).toHaveBeenCalledTimes(1);
  expect(logger.error).toHaveBeenCalledWith(
    expect.objectContaining({
      err: expect.objectContaining({ message: "Failed to publish" }),
      errorName: "TypeError",
      errorMessage: "Failed to publish",
      errorStack: expect.stringContaining("publishPost"),
      errorSource: "browser",
      browserCritical: false,
      clientUrl: undefined,
      clientUserAgent: undefined,
    }),
    "Unhandled browser error",
  );
});

it("only gives error-boundary reports critical browser priority", async () => {
  for (const [area, expected] of [
    ["app.error-boundary", true],
    ["app.global-error-boundary", true],
    ["window.error", false],
  ]) {
    await POST(
      request({ message: "failed", context: { area, browserCritical: !expected }, error: { message: "failed" } }),
    );
    expect(logger.error).toHaveBeenLastCalledWith(
      expect.objectContaining({ errorSource: "browser", browserCritical: expected }),
      "failed",
    );
  }
});

it.each([
  ["/", "/"],
  ["/billing/plans?code=private#fragment", "/billing/plans"],
  ["/invite/private", "/invite"],
  ["/posts/private/edit/advanced/private", "/posts"],
  ["/accounts/connect/private", "/accounts"],
  ["/unknown/private", "/other"],
])("attributes the exported report to a bounded browser page for %s", async (input, path) => {
  const origin = "https://app.simplepost.social";
  await POST(request({ url: origin + input, error: { message: "Page cannot render" } }));
  const [details] = logger.error.mock.calls[0];
  expect(details).toMatchObject({ path, clientUrl: origin + path, client: { url: origin + path } });
  expect(JSON.stringify(details)).not.toContain("private");
  expect(buildErrorReport("Simple Post", details.err, details).attributes["url.path"]).toBe(path);
});

it.each(["invalid", "https://other.invalid/posts", "https://user:pass@app.simplepost.social/"])(
  "preserves the error without accepting an untrusted page URL %s",
  async (url) => {
    await POST(request({ url, message: "Page cannot render" }));
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/internal/client-errors", clientUrl: undefined }),
      "Page cannot render",
    );
  },
);

it("accepts the configured app origin behind a reverse proxy", async () => {
  const previous = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "https://public.example";
  try {
    await POST(request({ url: "https://public.example/schedule/advanced/private" }));
    expect(logger.error.mock.calls[0][0].path).toBe("/schedule");
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previous;
  }
});
