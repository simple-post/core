import { describeFailure, failureReasons } from "@/lib/posting/failure-display";

const copy = (source: string, values: Record<string, unknown> = {}) =>
  source.replaceAll(/{{(\w+)}}/g, (_, name: string) => String(values[name]));

it("replaces a network's developer text and keeps it as a detail", () => {
  const raw = "(#100) Param location_id is not a valid location page ID";
  expect(describeFailure({ platform: "instagram", message: raw, error: "INVALID_CONTENT" }, copy)).toEqual({
    platform: "instagram",
    platformName: "Instagram",
    text: "Instagram doesn't recognize the chosen location. Pick another one or remove it, then try again.",
    detail: raw,
  });
});

it("keeps a message that already reads well", () => {
  expect(describeFailure({ platform: "x", message: "This post is a duplicate." }, copy)).toMatchObject({
    text: "This post is a duplicate.",
    detail: null,
  });
});

it("explains a bare error code", () => {
  expect(describeFailure({ platform: "threads", error: "CREDENTIALS_ERROR" }, copy)).toMatchObject({
    text: "Threads no longer accepts this connection. Reconnect the account, then try again.",
    detail: null,
  });
});

it("lists every failed account, or the single message of an older post", () => {
  const failedPlatforms = [
    { platform: "x", message: "Too long." },
    { platform: "facebook", error: "RATE_LIMIT_ERROR" },
  ];
  expect(failureReasons({ errorDetails: { failedPlatforms } }, copy).map((reason) => reason.platform)).toEqual([
    "x",
    "facebook",
  ]);
  expect(failureReasons({ errorMessage: "Too long." }, copy)).toEqual([
    { platform: null, platformName: null, text: "Too long.", detail: null },
  ]);
  expect(failureReasons({}, copy)).toEqual([]);
});
