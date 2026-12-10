import { validateContentForPlatform } from "../src/validation";

import type { Content, PostOptions } from "../src/types/post";

const viaFacebook = (placement?: "post" | "story" | "both"): PostOptions => ({
  instagram: {
    ...(placement && { placement }),
    paidPartnership: true,
    credentials: { accessToken: "token", businessAccountId: "business", graphApi: "facebook" },
  },
});
const image = (name: string) => ({ type: "image" as const, url: `https://example.com/${name}.jpg` });
const video = { type: "video" as const, url: "https://example.com/video.mp4" };
const labelIssues = (content: Content, options: PostOptions) =>
  validateContentForPlatform("instagram", content, options).errors.filter((issue) =>
    issue.code.startsWith("instagram_paid_partnership"),
  );

it.each([
  ["a photo", { media: [image("a")] }, undefined],
  ["a carousel", { media: [image("a"), image("b"), video] }, undefined],
  ["a Reel", { media: [video] }, "post" as const],
  ["Reel and Story", { media: [video] }, "both" as const],
])("allows the Paid Partnership label on %s", (_name, content, placement) => {
  expect(labelIssues({ text: "Sponsored", ...content }, viaFacebook(placement))).toEqual([]);
});

it("rejects the label on a Story-only placement", () => {
  expect(labelIssues({ media: [video] }, viaFacebook("story"))).toEqual([
    expect.objectContaining({ code: "instagram_paid_partnership_unavailable" }),
  ]);
});

it("still requires the Facebook Page connection", () => {
  const options: PostOptions = {
    instagram: { paidPartnership: true, credentials: { accessToken: "token", businessAccountId: "business" } },
  };
  expect(labelIssues({ media: [image("a")] }, options)).toEqual([
    expect.objectContaining({ message: expect.stringContaining("Facebook Page") }),
  ]);
});
