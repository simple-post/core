import { publishReasonCode } from "@/lib/analytics/publish-reasons";

it("keeps error codes and maps free-text errors to bounded reason codes", () => {
  expect(publishReasonCode({ success: true, error: "NO_ERROR" })).toBeUndefined();
  expect(publishReasonCode({ success: true })).toBeUndefined();
  expect(publishReasonCode({ success: false, error: "PUBLISH_REJECTED" })).toBe("PUBLISH_REJECTED");
  expect(publishReasonCode({ success: false, error: "Request timed out after 30s" })).toBe("NETWORK_ERROR");
  expect(publishReasonCode({ success: false, error: "Too Many Requests (429)" })).toBe("RATE_LIMIT_ERROR");
  expect(publishReasonCode({ success: false, error: "Video duration exceeds the limit" })).toBe("MEDIA_ERROR");
  expect(publishReasonCode({ success: false, error: "Skipped due to earlier failure" })).toBe("SKIPPED_AFTER_FAILURE");
  expect(publishReasonCode({ success: false, error: "Something odd from person@example.com" })).toBe(
    "UNCLASSIFIED_ERROR",
  );
  expect(publishReasonCode({ success: false })).toBe("UNKNOWN_ERROR");
});
