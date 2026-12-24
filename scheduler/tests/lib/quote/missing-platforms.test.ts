import { platformsMissingQuoteSource } from "@/lib/quote/targets";
import type { AccountPublishResult } from "@/types";

const accounts = [
  { id: "x1", platform: "twitter" },
  { id: "x2", platform: "x" },
  { id: "th", platform: "threads" },
  { id: "li", platform: "linkedin" },
  { id: "bs", platform: "bluesky" },
  { id: "ig", platform: "instagram" },
];
const pick = (...ids: string[]) => accounts.filter((account) => ids.includes(account.id));
const result = (accountId: string, platform: string, extra: Partial<AccountPublishResult> = {}) => ({
  [accountId]: { accountId, platform, success: true, postId: "p", completedAt: "", ...extra },
});

it("names only quote-capable platforms where a published source is missing", () => {
  const source = { status: "published" as const, accountIds: ["th"], accountResults: result("th", "threads") };
  expect(platformsMissingQuoteSource(source, pick("x1", "x2", "th", "li", "ig"), accounts)).toEqual(["x", "linkedin"]);
  expect(platformsMissingQuoteSource(source, pick("th", "ig"), accounts)).toEqual([]);
});

it("covers a second account on a platform where the source is published", () => {
  const source = { status: "published" as const, accountIds: ["x1"], accountResults: result("x1", "twitter") };
  expect(platformsMissingQuoteSource(source, pick("x2"), accounts)).toEqual([]);
});

it("counts a failed or unlinkable source account as missing", () => {
  const failed = result("x1", "twitter", { success: false });
  expect(
    platformsMissingQuoteSource(
      { status: "published", accountIds: ["x1", "bs"], accountResults: { ...failed, ...result("bs", "bluesky") } },
      pick("x1", "bs"),
      accounts,
    ),
  ).toEqual(["x", "bluesky"]);
});

it("expects a scheduled source on every platform it targets", () => {
  expect(platformsMissingQuoteSource({ status: "scheduled", accountIds: ["x1"] }, pick("x2", "li"), accounts)).toEqual([
    "linkedin",
  ]);
});
