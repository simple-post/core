import { splitPlatformSupport, SUPPORT_PLATFORMS } from "@/lib/platform-support";

const implemented = (platform: string) => platform !== "tiktok";

it("lists the granted platforms as supported and everything else as coming soon", () => {
  expect(splitPlatformSupport(["x", "bluesky"], implemented)).toEqual({
    supported: ["x", "bluesky"],
    comingSoon: ["instagram", "threads", "facebook", "youtube", "tiktok"],
  });
});

it("treats every implemented platform as supported when nothing restricts the grant", () => {
  const split = splitPlatformSupport(undefined, implemented);
  expect(split.supported).toEqual(SUPPORT_PLATFORMS.filter((platform) => platform !== "tiktok"));
  expect(split.comingSoon).toEqual(["tiktok"]);
});

it("keeps a granted platform coming soon while its integration does not exist", () => {
  expect(splitPlatformSupport(["x", "tiktok"], implemented).supported).toEqual(["x"]);
});

it("reports nothing as supported for an empty grant", () => {
  const split = splitPlatformSupport([], implemented);
  expect(split.supported).toEqual([]);
  expect(split.comingSoon).toEqual([...SUPPORT_PLATFORMS]);
});
