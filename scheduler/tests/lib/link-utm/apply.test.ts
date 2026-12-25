import { applyLinkUtm, keepFittedMedia, tagPostContent } from "@/lib/link-utm/apply";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";

const campaign = { source: "newsletter", medium: "social", campaign: "spring" };

describe("applyLinkUtm", () => {
  it("adds campaign parameters to http and https links and leaves the rest of the text", () => {
    expect(applyLinkUtm("See https://example.com/pricing today.", campaign)).toBe(
      "See https://example.com/pricing?utm_source=newsletter&utm_medium=social&utm_campaign=spring today.",
    );
  });

  it("keeps existing query parameters and fragments and replaces the same utm key", () => {
    expect(
      applyLinkUtm("https://example.com/a?ref=1&utm_source=old#start", { source: "newsletter", content: "button" }),
    ).toBe("https://example.com/a?ref=1&utm_source=newsletter&utm_content=button#start");
  });

  it("does not touch mailto links, punctuation, or balanced parentheses inside a URL", () => {
    const text = "Mail me at mailto:hi@example.com or read (https://example.com/docs).";
    expect(applyLinkUtm(text, campaign)).toBe(
      "Mail me at mailto:hi@example.com or read (https://example.com/docs?utm_source=newsletter&utm_medium=social&utm_campaign=spring).",
    );
    expect(applyLinkUtm("https://en.wikipedia.org/wiki/URL_(disambiguation)", { source: "x" })).toBe(
      "https://en.wikipedia.org/wiki/URL_(disambiguation)?utm_source=x",
    );
  });

  it("is stable when applied twice and skips text without a campaign", () => {
    const once = applyLinkUtm("Go to https://example.com/a, then https://example.com/b!", campaign);
    expect(applyLinkUtm(once, campaign)).toBe(once);
    expect(applyLinkUtm("https://example.com", null)).toBe("https://example.com");
  });

  it("encodes parameter values", () => {
    expect(applyLinkUtm("https://example.com", { campaign: "spring sale" })).toBe(
      "https://example.com/?utm_campaign=spring+sale",
    );
  });
});

describe("tagPostContent", () => {
  it("tags the root, thread, and per-account text without changing media", () => {
    const media = [{ url: "https://cdn.example/a.jpg" }];
    const tagged = tagPostContent(
      {
        message: "Root https://example.com/root",
        thread: [{ message: "Next https://example.com/next", media }],
        accountOverrides: {
          bluesky: { message: "Sky https://example.com/sky", thread: [{ message: "More https://example.com/more" }] },
        },
      },
      campaign,
    );
    expect(tagged.message).toContain("utm_campaign=spring");
    expect(tagged.thread?.[0].message).toContain("example.com/next?");
    expect(tagged.thread?.[0].media).toBe(media);
    expect(tagged.accountOverrides?.bluesky.message).toContain("example.com/sky?");
    expect(tagged.accountOverrides?.bluesky.thread?.[0].message).toContain("example.com/more?");
  });
});

describe("keepFittedMedia", () => {
  it("keeps the original text and takes the media fitted in the tagged copy", () => {
    const image = (url: string) => [{ url }];
    const content = {
      message: "Root",
      thread: [{ message: "https://example.com/next", media: image("thread.png") }],
      accountOverrides: {
        a: {
          message: "https://example.com/a",
          media: image("override.png"),
          thread: [{ message: "https://example.com/more", media: image("nested.png") }],
        },
      },
    };
    const tagged = tagPostContent(content, campaign);
    // Fitting replaces media on the object it was given.
    tagged.thread[0].media = image("thread.jpg");
    tagged.accountOverrides.a.media = image("override.jpg");
    tagged.accountOverrides.a.thread[0].media = image("nested.jpg");
    expect(content.thread[0].media).toEqual(image("thread.png"));

    keepFittedMedia(content, tagged);

    expect(content).toEqual({
      message: "Root",
      thread: [{ message: "https://example.com/next", media: image("thread.jpg") }],
      accountOverrides: {
        a: {
          message: "https://example.com/a",
          media: image("override.jpg"),
          thread: [{ message: "https://example.com/more", media: image("nested.jpg") }],
        },
      },
    });
  });
});

describe("normalizeLinkUtm", () => {
  it("drops blank fields and rejects an empty campaign", () => {
    expect(normalizeLinkUtm({ source: "  newsletter ", medium: "  " })).toEqual({ source: "newsletter" });
    expect(normalizeLinkUtm({})).toBeNull();
    expect(normalizeLinkUtm(null)).toBeNull();
  });
});
