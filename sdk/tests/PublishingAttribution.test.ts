import { AccountOptionsMapSchema } from "../src/types/api";
import { buildReplyOverlay } from "../src/utils/thread";
import { validateContentForPlatform } from "../src/validation";
import { attributionError, locateMentions } from "../src/validation/attribution";

import type { Content, PostOptions } from "../src/types/post";

const photo: Content = { text: "Acme", media: [{ type: "image", path: "a.jpg", id: "a" }] };
const tag = { mediaIndex: 0, username: "sam", x: 0.1, y: 0.5 };
it("accepts typed API options and detects bad coordinates, names, IDs and invitation count", () => {
  expect(AccountOptionsMapSchema.safeParse({ a: { instagramTags: [tag], collaborators: ["alex"] } }).success).toBe(
    true,
  );
  for (const options of [
    { instagramTags: [{ ...tag, x: 2 }] },
    { instagramTags: [null] },
    { linkedinMentions: [{ name: "", urn: "123" }] },
    { collaborators: ["a", "b", "c", "d"] },
    { taggedUserIds: ["@abc"] },
  ])
    expect(AccountOptionsMapSchema.safeParse({ a: options }).success).toBe(false);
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
  expect(attributionError("bluesky", photo, { bluesky: { collaborators: ["alex"] } } as PostOptions)).toMatch(
    /only on instagram/,
  );
});
it("keeps X media tags on the root and blocks invitations on stories before feed delivery", () => {
  expect(buildReplyOverlay("x", { parentPostId: "123" })?.options).toMatchObject({ taggedUserIds: undefined });
  expect(attributionError("instagram", photo, { instagram: { placement: "both", collaborators: ["sam"] } })).toMatch(
    /regular post/,
  );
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
