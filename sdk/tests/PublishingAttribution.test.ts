import { z } from "zod";

import { AccountOptionsMapSchema } from "../src/types/api";
import { AttributionFields } from "../src/types/post";
import { buildReplyOverlay } from "../src/utils/thread";
import { validateContentForPlatform } from "../src/validation";
import { attributionError, locateMentions } from "../src/validation/attribution";

import type { Content, Platform, PostOptions } from "../src/types/post";

const photo: Content = { text: "Acme", media: [{ type: "image", path: "a.jpg", id: "a" }] };
const tag = { mediaIndex: 0, username: "sam", x: 0.1, y: 0.5 };
it("keeps the options out of the published schema and still checks coordinates, names and IDs", () => {
  const options = { instagramTags: [tag], collaborators: ["alex"] };
  expect(AccountOptionsMapSchema.parse({ a: options })).toEqual({ a: options });
  expect(JSON.stringify(z.toJSONSchema(AccountOptionsMapSchema, { io: "input" }))).not.toMatch(
    new RegExp(Object.keys(AttributionFields).join("|")),
  );
  const invalid: [Platform, object][] = [
    ["instagram", { instagramTags: [{ ...tag, x: 2 }] }],
    ["linkedin", { linkedinMentions: [{ name: "", urn: "123" }] }],
    ["x", { taggedUserIds: ["@abc"] }],
  ];
  for (const [platform, value] of invalid)
    expect(attributionError(platform, photo, { [platform]: value } as PostOptions)).toBeTruthy();
});
it("blocks ambiguous, overlapping, incomplete and stale selections", () => {
  expect(() => locateMentions("Acme Acme", [{ name: "Acme" }])).toThrow("exactly once");
  expect(() => locateMentions("Acme Ltd", [{ name: "Acme" }, { name: "Acme Ltd" }])).toThrow("overlap");
  expect(attributionError("instagram", photo, { instagram: { instagramTags: [{ ...tag, mediaId: "b" }] } })).toMatch(
    /attachment/,
  );
  expect(
    attributionError("instagram", photo, { instagram: { instagramTags: [null] } } as unknown as PostOptions),
  ).toMatch(/instagramTags/);
  expect(attributionError("bluesky", photo, { bluesky: { instagramTags: [tag] } } as PostOptions)).toMatch(
    /only on instagram/,
  );
});
it("keeps X media tags on the root and leaves collaborators to the Instagram checks", () => {
  expect(buildReplyOverlay("x", { parentPostId: "123" })?.options).toMatchObject({ taggedUserIds: undefined });
  expect(
    attributionError("instagram", photo, { instagram: { placement: "story", collaborators: ["sam"] } }),
  ).toBeUndefined();
  expect(
    attributionError("instagram", photo, { instagram: { placement: "story", instagramTags: [tag] } }),
  ).toBeUndefined();
});

it("returns attribution errors through feed validation and accepts video tags without coordinates", () => {
  const validation = validateContentForPlatform("linkedin", photo, {
    linkedin: { linkedinMentions: [{ name: "Acme ", urn: "urn:li:organization:1" }] },
  });
  expect(validation.isValid).toBe(false);
  expect(validation.errors.map((issue) => issue.code)).toContain("invalid_attribution");
  expect(
    attributionError(
      "instagram",
      { media: [{ type: "video", path: "clip.mp4" }] },
      { instagram: { instagramTags: [{ username: "sam", mediaIndex: 0 }] } },
    ),
  ).toBeUndefined();
});

it("rejects normalized duplicate handles and conflicting tag formats", () => {
  const tag = { username: "sam", x: 0.2, y: 0.3, mediaIndex: 0 };
  expect(
    attributionError("instagram", photo, { instagram: { instagramTags: [tag, { ...tag, username: "@Sam" }] } }),
  ).toMatch(/only once/);
  expect(attributionError("instagram", photo, { instagram: { instagramTags: [tag], userTags: [tag] } })).toMatch(
    /one Instagram/,
  );
});
