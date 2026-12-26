import { type Item, teamPollInterval } from "@/components/workspaces/types";
import { livePostInterval } from "@/hooks/use-posts";
import type { SocialPost } from "@/types";

const now = Date.parse("2030-01-01T10:00:00Z");
const post = (status: string, minutes?: number, paused = false) =>
  ({
    status,
    scheduledFor: minutes === undefined ? null : new Date(now + minutes * 60_000),
    category: { paused },
  }) as unknown as SocialPost;

it("polls a post that is being sent until it has a result", () => {
  expect(livePostInterval(post("pending", -1), now)).toBe(3000);
  for (const status of ["published", "failed", "draft"]) expect(livePostInterval(post(status, -1), now)).toBe(false);
});

it("only polls failed post details while waiting for reconciliation", () => {
  const failed = post("failed");
  expect(livePostInterval({ ...failed, needsReconciliation: true }, now)).toBe(30_000);
  expect(livePostInterval({ ...failed, needsReconciliation: false }, now)).toBe(false);
});

it("wakes up when a scheduled post becomes due, then polls for a limited time", () => {
  expect(livePostInterval(post("scheduled", 10), now)).toBe(600_000);
  expect(livePostInterval(post("scheduled", -1), now)).toBe(5000);
  expect(livePostInterval(post("scheduled", -16), now)).toBe(false);
  expect(livePostInterval(post("scheduled", 60 * 24 * 90), now)).toBe(3_600_000);
});

it("does not poll a post held by a paused category", () => {
  expect(livePostInterval(post("scheduled", -1, true), now)).toBe(false);
});

it("refreshes a team page quickly while a post is due or being sent", () => {
  const team = (status: string, minutes: number) =>
    ({
      deliveredAt: "2030-01-01T09:00:00Z",
      plannedAt: new Date(now + minutes * 60_000).toISOString(),
      variants: [{ accountId: "a" }],
      currentReviewId: "r",
      reviews: [{ id: "r", deliveries: [{ status }] }],
    }) as unknown as Item;
  expect(teamPollInterval(undefined, now)).toBe(30_000);
  expect(teamPollInterval([team("scheduled", 10)], now)).toBe(30_000);
  expect(teamPollInterval([team("scheduled", 0.2)], now)).toBe(12_000);
  expect(teamPollInterval([team("scheduled", 10), team("scheduled", -1)], now)).toBe(5000);
  expect(teamPollInterval([team("scheduled", -16)], now)).toBe(30_000);
  expect(teamPollInterval([team("published", -1), team("pending", -1)], now)).toBe(5000);
});
