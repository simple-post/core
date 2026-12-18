import { validateContentForPlatform } from "../src/validation";
import { validateInspectedMedia } from "../src/validation/media-rules";

import type { Content, PostOptions } from "../src/types/post";
import type { MediaInspection } from "../src/utils/media-inspection";

const image = { type: "image" as const, url: "https://example.com/photo.jpg" };
const video = { type: "video" as const, url: "https://example.com/video.mp4" };
const facebook = {
  credentials: { accessToken: "token", businessAccountId: "business", graphApi: "facebook" as const },
};

function errors(content: Content, instagram: PostOptions["instagram"]) {
  return validateContentForPlatform("instagram", content, { instagram }).errors.map((issue) => issue.code);
}

it("accepts one photo as an Instagram Story and warns that the caption is unused", () => {
  const result = validateContentForPlatform(
    "instagram",
    { text: "Hello", media: [image] },
    {
      instagram: { placement: "story" },
    },
  );
  expect(result.isValid).toBe(true);
  expect(result.warnings).toContainEqual(expect.objectContaining({ code: "story_caption_ignored" }));
});

it("still requires one video for a Facebook Story", () => {
  expect(validateContentForPlatform("instagram", { media: [image] }).errors).toEqual([]);
  expect(
    validateContentForPlatform("facebook", { media: [image] }, { facebook: { placement: "story" } }).errors,
  ).toContainEqual(expect.objectContaining({ code: "story_video_required" }));
});

it("rejects collaborators on a Story and warns when the same post also publishes to the feed", () => {
  expect(errors({ media: [image] }, { placement: "story", collaborators: ["partner"] })).toContain(
    "instagram_story_option_unsupported",
  );
  const both = validateContentForPlatform(
    "instagram",
    { text: "Hello", media: [image] },
    {
      instagram: { placement: "both", collaborators: ["partner"], userTags: [{ username: "friend", x: 0.2, y: 0.3 }] },
    },
  );
  expect(both.errors.map((issue) => issue.code)).not.toContain("instagram_story_option_unsupported");
  expect(both.warnings).toContainEqual(expect.objectContaining({ code: "instagram_story_option_omitted" }));
});

it("requires photo tag positions on the feed and allows a Story mention without them", () => {
  expect(errors({ media: [image] }, { userTags: [{ username: "friend" }] })).toContain("instagram_user_tag_position");
  expect(errors({ media: [image] }, { placement: "story", userTags: [{ username: "friend" }] })).not.toContain(
    "instagram_user_tag_position",
  );
  expect(errors({ media: [video] }, { userTags: [{ username: "friend", x: 0.2, y: 0.2 }] })).toContain(
    "instagram_user_tag_position",
  );
});

it("requires a Facebook Page connection for polls and product tags", () => {
  expect(
    errors({ text: "Question", media: [image] }, { poll: { optionA: "Yes", optionB: "No" }, ...facebook }),
  ).not.toContain("instagram_facebook_login_required");
  expect(
    errors(
      { text: "Question", media: [image] },
      {
        poll: { optionA: "Yes", optionB: "No" },
        credentials: { accessToken: "token", businessAccountId: "business" },
      },
    ),
  ).toContain("instagram_facebook_login_required");
});

it("keeps feed ratio checks off photo Stories and requires JPEG", () => {
  const portrait = {
    contentType: "image/jpeg",
    width: 1080,
    height: 1920,
  } as MediaInspection;
  expect(validateInspectedMedia("instagram", portrait, { mediaCount: 1, placement: "story" })).toEqual([]);
  expect(validateInspectedMedia("instagram", portrait, { mediaCount: 1, placement: "both" })).toContainEqual(
    expect.objectContaining({ code: "feed_aspect_ratio_unsupported" }),
  );
  expect(
    validateInspectedMedia(
      "instagram",
      { ...portrait, contentType: "image/png" },
      { mediaCount: 1, placement: "story" },
    ),
  ).toContainEqual(expect.objectContaining({ code: "story_image_format_unsupported" }));
});
