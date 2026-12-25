import { getDisplayMessage, getValidationRulesForPlatform, validateContentForPlatform } from "../src/validation";

describe("Threads link validation", () => {
  const sources = [
    "https://example.com/photos/1",
    "https://example.com/photos/2",
    "https://example.com/photos/3",
    "https://example.com/photos/4",
    "https://example.org/music?track=123",
  ];

  it("counts unique links in a video caption, excluding the video URL", () => {
    const media = [{ type: "video" as const, url: "https://cdn.example.com/clip.mp4" }];
    const credits = sources.join("\n");
    expect(getValidationRulesForPlatform("threads").text?.maxUniqueLinks).toBe(5);
    expect(validateContentForPlatform("threads", { text: credits, media }).isValid).toBe(true);

    const text = `${credits}\nhttps://creativecommons.org/licenses/by/4.0/`;
    const result = validateContentForPlatform("threads", { text, media });
    expect(result).toMatchObject({
      isValid: false,
      errors: [
        {
          platform: "threads",
          severity: "error",
          code: "too_many_links",
          field: "text",
          limit: 5,
          actual: 6,
          message: expect.stringContaining("5 unique links per post. This post has 6."),
        },
      ],
    });
    expect(getDisplayMessage(result.errors[0])?.values).toEqual({ limit: 5, actual: 6 });
    expect(validateContentForPlatform("facebook", { text }).isValid).toBe(true);
  });

  it("ignores email addresses and repeated links with surrounding punctuation", () => {
    const text = `${sources.join(", ")}. (${sources[0]}) https://EXAMPLE.com/photos/1 user@other.com`;
    expect(validateContentForPlatform("threads", { text }).isValid).toBe(true);
  });

  it("counts a redirect URL once even with a nested URL, punctuation, or a new domain suffix", () => {
    const redirect = "https://example.test/go?url=https://example.com/test";
    const text = `${sources.slice(0, 4).join(" ")} (${redirect}). ${redirect},`;
    expect(validateContentForPlatform("threads", { text }).isValid).toBe(true);
    expect(validateContentForPlatform("threads", { text: `${text} example.com/test` }).errors).toMatchObject([
      { code: "too_many_links", actual: 6 },
    ]);
  });

  it("counts distinct queries and bare domains", () => {
    const text = `${sources.join(" ")} https://example.org/music?track=456 www.example.com`;
    expect(validateContentForPlatform("threads", { text }).errors).toMatchObject([
      { code: "too_many_links", actual: 7 },
    ]);
  });
});
