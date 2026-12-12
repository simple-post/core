import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { PlatformPostPreview } from "@/features/platform-preview";
import type { ConnectedAccount, MediaFile, ThreadSegment } from "@/types";

import type { PostPreviewData } from "@simple-post/preview-react";

let mockPreviewData: PostPreviewData | undefined;

jest.mock("@simple-post/preview-react", () => ({
  PostPreview: ({ data }: { data: PostPreviewData }) => {
    mockPreviewData = data;
    return null;
  },
}));

const account = {
  id: "account-1",
  platform: "x",
  displayName: "Example",
  username: "example",
  profilePicture: null,
  updatedAt: new Date("2026-01-01"),
} as ConnectedAccount;

function image(id: string): MediaFile {
  return { id, type: "image", url: `https://example.com/${id}.jpg`, filename: `${id}.jpg` } as MediaFile;
}

function renderPreview(props: Partial<Parameters<typeof PlatformPostPreview>[0]> = {}): PostPreviewData | undefined {
  mockPreviewData = undefined;
  renderToStaticMarkup(
    createElement(PlatformPostPreview, {
      message: "Root post",
      media: [image("root-1"), image("root-2"), image("root-3")],
      selectedAccounts: [account],
      ...props,
    }),
  );
  return mockPreviewData as PostPreviewData | undefined;
}

describe("scheduler post preview content", () => {
  it("shows saved text, attachments and replies when a read-only post has no destination", () => {
    const markup = renderToStaticMarkup(
      createElement(PlatformPostPreview, {
        message: "Saved draft",
        media: [image("saved-photo")],
        thread: [{ message: "Saved reply", media: [image("reply-photo")] }],
        selectedAccounts: [],
        showSavedContentWithoutPreview: true,
      }),
    );
    expect(markup).toContain("Saved draft");
    expect(markup).toContain('alt="saved-photo.jpg"');
    expect(markup).toContain("Saved reply");
    expect(markup).toContain('alt="reply-photo.jpg"');
  });

  it("sends every root image and every reply image to an expanded preview", () => {
    const thread: ThreadSegment[] = Array.from({ length: 12 }, (_, index) => ({
      message: `Reply ${index + 1}`,
      media: [image(`reply-${index + 1}-a`), image(`reply-${index + 1}-b`)],
    }));

    const preview = renderPreview({ thread });

    expect(preview?.threadLayout).toBe("expand");
    expect(preview?.media?.map((item) => item.id)).toEqual(["root-1", "root-2", "root-3"]);
    expect(preview?.thread).toHaveLength(12);
    expect(preview?.thread?.[11]?.media?.map((item) => item.id)).toEqual(["reply-12-a", "reply-12-b"]);
  });

  it("uses account-specific thread and image overrides when present", () => {
    const preview = renderPreview({
      thread: [{ message: "Shared reply", media: [image("shared")] }],
      accountOverrides: {
        "account-1": {
          media: [image("override-1"), image("override-2")],
          thread: [{ message: "Account reply", media: [image("override-reply-1"), image("override-reply-2")] }],
        },
      },
    });

    expect(preview?.media?.map((item) => item.id)).toEqual(["override-1", "override-2"]);
    expect(preview?.thread?.[0]?.message).toBe("Account reply");
    expect(preview?.thread?.[0]?.media?.map((item) => item.id)).toEqual(["override-reply-1", "override-reply-2"]);
  });
});

it("renders plain account overrides for registered platforms awaiting a native preview", () => {
  const html = renderToStaticMarkup(
    createElement(PlatformPostPreview, {
      selectedAccounts: [{ ...account, platform: "discord" }],
      message: "Shared copy",
      media: [],
      accountOverrides: { [account.id]: { message: "Only for this channel", media: [image("override")] } },
    }),
  );
  expect(html).toContain("Only for this channel");
  expect(html).toContain("https://example.com/override.jpg");
  expect(html).not.toContain("Shared copy");
});

it("previews WordPress formatting only with opt-in and keeps HTML inert", () => {
  const preview = (bodyFormat: "plain" | "markdown") =>
    renderToStaticMarkup(
      createElement(PlatformPostPreview, {
        selectedAccounts: [{ ...account, platform: "wordpress" }],
        message: "## **News**\n\n<script>unsafe</script> [bad](javascript:bad) [site](https://example.org/)",
        media: [],
        accountOptions: { [account.id]: { bodyFormat } },
      }),
    );
  expect(preview("plain")).toContain("## **News**");
  const formatted = preview("markdown");
  expect(formatted).toContain("<h2><strong>News</strong></h2>");
  expect(formatted).toContain('href="https://example.org/"');
  expect(formatted).toContain("&lt;script&gt;");
  expect(formatted).not.toContain('href="javascript:');
});

it("shows the effective Lemmy title, link and NSFW marker", () => {
  const html = renderToStaticMarkup(
    createElement(PlatformPostPreview, {
      selectedAccounts: [{ ...account, platform: "lemmy" }],
      message: "# The route map\n\nHere is the spring ride.",
      media: [],
      accountOptions: { [account.id]: { link: "https://example.net/map", sensitive: true } },
    }),
  );
  expect(html).toContain("<h3>The route map</h3>");
  expect(html).toContain("https://example.net/map");
  expect(html).toContain("NSFW");
});

it("renders Slack thread segments and their media under the selected bot message", () => {
  const html = renderToStaticMarkup(
    createElement(PlatformPostPreview, {
      selectedAccounts: [{ ...account, platform: "slack" }],
      message: "Channel update",
      media: [],
      thread: [{ message: "Follow-up", media: [image("attachment")] }],
    }),
  );
  expect(html).toContain("Channel update");
  expect(html).toContain("Follow-up");
  expect(html).toContain("https://example.com/attachment.jpg");
});
