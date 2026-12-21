import { Feature } from "@prisma/client";

import { requireInstagramDiscovery, hasFeature } from "@/lib/features";
import {
  assertInstagramPublishingAccess,
  instagramPublishingRequiresBigBang,
} from "@/lib/posting/instagram-publishing-access";
import type { MediaFile } from "@/types";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn(), requireInstagramDiscovery: jest.fn() }));

const photo = { id: "photo", type: "image", url: "https://example.com/photo.jpg" } as MediaFile;
const video = { id: "video", type: "video", url: "https://example.com/video.mp4" } as MediaFile;
const instagram = { id: "ig", platform: "instagram" };

it("leaves video Stories and Paid Partnership available without BIGBANG", () => {
  expect(
    instagramPublishingRequiresBigBang([instagram], { ig: { placement: "story", paidPartnership: true } }, [video]),
  ).toBe(false);
  expect(instagramPublishingRequiresBigBang([instagram], { ig: { placement: "both" } }, [video])).toBe(false);
});

it("requires BIGBANG for a photo Story and for the extra Instagram options", () => {
  expect(instagramPublishingRequiresBigBang([instagram], { ig: { placement: "story" } }, [photo])).toBe(true);
  expect(instagramPublishingRequiresBigBang([instagram], { ig: { placement: "both" } }, [photo])).toBe(true);
  expect(instagramPublishingRequiresBigBang([instagram], { ig: { collaborators: ["partner"] } }, [photo])).toBe(true);
  expect(instagramPublishingRequiresBigBang([instagram], { ig: { aiGenerated: false } }, [photo])).toBe(false);
  expect(
    instagramPublishingRequiresBigBang([{ id: "x", platform: "x" }], { x: { collaborators: ["partner"] } }, [photo]),
  ).toBe(false);
});

it("rejects the gated Instagram options unless the account has BIGBANG", async () => {
  jest.mocked(hasFeature).mockResolvedValueOnce(false);
  await expect(
    assertInstagramPublishingAccess("user", [instagram], { ig: { locationId: "123" } }, [photo]),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(hasFeature).toHaveBeenCalledWith("user", Feature.BIGBANG);

  jest.mocked(hasFeature).mockResolvedValueOnce(true);
  await expect(
    assertInstagramPublishingAccess("user", [instagram], { ig: { placement: "story" } }, [photo]),
  ).resolves.toBeUndefined();
});

it("permits clearing tags but requires discovery for a populated product list", async () => {
  await assertInstagramPublishingAccess("user", [instagram], { ig: { productTags: [] } }, [photo]);
  expect(requireInstagramDiscovery).not.toHaveBeenCalled();
  jest.mocked(requireInstagramDiscovery).mockRejectedValueOnce(new Error("disabled"));
  await expect(
    assertInstagramPublishingAccess(
      "user",
      [{ ...instagram, platform: "Instagram" }],
      { ig: { productTags: [{ productId: "123" }] } },
      [photo],
    ),
  ).rejects.toThrow("disabled");
});
