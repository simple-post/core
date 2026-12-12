import { logClientError } from "@/lib/logger/client";

it("does not let a global diagnostic deduplicate away a blocking boundary alert", () => {
  const fetcher = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const error = new Error("Page cannot render");
    logClientError(error, "Unhandled browser error");
    logClientError(error, "Boundary failed", { area: "app.error-boundary" });
    logClientError(error, "Boundary failed", { area: "app.error-boundary" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).context.area).toBe("app.error-boundary");
  } finally {
    jest.restoreAllMocks();
  }
});

it("removes invite codes before sending the browser page to the server", () => {
  const fetcher = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  jest.spyOn(console, "error").mockImplementation(() => {});
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: "https://app.example", pathname: "/invite/private-code" } },
  });
  try {
    logClientError(new Error("Cannot render invitation"));
    const body = String(fetcher.mock.calls[0][1]?.body);
    expect(JSON.parse(body).url).toBe("https://app.example/invite");
    expect(body).not.toContain("private-code");
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
    jest.restoreAllMocks();
  }
});
