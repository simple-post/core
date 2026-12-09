jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn() }));
import { recordFunnelEvent } from "@/lib/analytics/events";
import { postStepForMode, recordPostStep, sessionInterface } from "@/lib/analytics/post-steps";

it("separates the interface a post step came from", () => {
  expect(sessionInterface({ session: { token: "mcp" } })).toBe("chat");
  expect(sessionInterface({ session: { token: "cli" } })).toBe("cli");
  expect(sessionInterface({ session: { token: "api_key" } })).toBe("api");
  expect(sessionInterface({ session: { token: "browser-session" } })).toBe("web");
  expect(sessionInterface({})).toBe("web");
  expect([postStepForMode("draft"), postStepForMode("schedule"), postStepForMode("now")]).toEqual([
    "draft_saved",
    "scheduled",
    "publish_requested",
  ]);
});

it("keeps one first step per account, step and interface", async () => {
  await recordPostStep("u", "previewed", "chat");
  expect(recordFunnelEvent).toHaveBeenCalledWith("u", "post_step", {
    key: "u:previewed:chat",
    channel: "mcp",
    properties: { step: "previewed", interface: "chat" },
  });
});
