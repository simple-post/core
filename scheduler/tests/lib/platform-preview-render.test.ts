import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { postCardDateLabel } from "@/components/visual/post-card-summary";
import { PlatformPostPreview } from "@/features/platform-preview";
import { sourceCopy } from "@/lib/i18n/source-copy";
import type { ConnectedAccount, MediaFile, SocialPost, ThreadSegment } from "@/types";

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

  it("passes image descriptions to previews for root and reply images", () => {
    const preview = renderPreview({
      media: [{ ...image("lake"), altText: "Mountain lake" }],
      thread: [{ message: "Second", media: [{ ...image("trees"), altText: "Pines" }] }],
    });
    expect(preview?.media?.[0]).toMatchObject({ filename: "lake.jpg", alt: "Mountain lake" });
    expect(preview?.thread?.[0]?.media?.[0].alt).toBe("Pines");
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

describe("split schedule display", () => {
  const selectedAccounts = [account, { ...account, id: "second" }, { ...account, id: "third", platform: "bluesky" }];
  const accountSchedules = selectedAccounts.map(({ id }, index) => ({
    accountId: id,
    scheduledFor: new Date(["2027-01-03T00:00Z", "2026-12-23T11:13Z", "2026-12-25T18:12Z"][index]),
  }));
  const earliest = accountSchedules[1].scheduledFor;

  it.each(accountSchedules)(
    "uses the stored time for $accountId even with two accounts on the same platform",
    ({ accountId, scheduledFor }) => {
      const preview = renderPreview({
        byAccount: true,
        activeAccountId: accountId,
        selectedAccounts,
        accountSchedules,
        previewDate: earliest,
      });
      expect(preview?.previewDate).toEqual(scheduledFor);
    },
  );

  it("shows a platform override in the live draft preview", () => {
    const preview = renderPreview({
      activePlatform: "bluesky",
      selectedAccounts,
      previewDate: earliest,
      platformTimes: { bluesky: "2027-01-03T00:00" },
    });
    expect(preview?.previewDate).toEqual(new Date("2027-01-03T00:00"));
  });

  it("lists each distinct time once in chronological order across New Year", () => {
    const label = postCardDateLabel(
      { status: "scheduled", scheduledFor: earliest, accountSchedules: [...accountSchedules, accountSchedules[0]] },
      "en-US",
      sourceCopy,
      "UTC",
    );
    expect(label.split(" · ")).toHaveLength(3);
    expect(label).toMatch(/Dec 23.*Dec 25.*Jan 3/);
  });
});

it("shows only the active account's attribution in a visual preview", () => {
  const markup = renderToStaticMarkup(
    createElement(PlatformPostPreview, {
      message: "Hello",
      media: [image("root")],
      selectedAccounts: [account],
      accountOptions: { "account-1": { taggedUserIds: ["789"] }, another: { collaborators: ["otherperson"] } },
    }),
  );
  expect(markup).toContain("Media tag · 789");
  expect(markup).not.toContain("otherperson");
});

it("shows the quoted post as it went out on the same platform", () => {
  const bluesky = { ...account, id: "bsky", platform: "bluesky" } as ConnectedAccount;
  const post = {
    message: "Original",
    media: [],
    accountIds: ["account-1", "bsky"],
    accountOverrides: { "account-1": { message: "Original on X" } },
  } as unknown as SocialPost;
  const quote = { post, accounts: [account, bluesky] };

  expect(JSON.stringify(renderPreview({ quote }))).toContain("Original on X");
  // Instagram has no quotes, so nothing is promised there.
  const instagram = { ...account, id: "ig", platform: "instagram" } as ConnectedAccount;
  expect(JSON.stringify(renderPreview({ quote, selectedAccounts: [instagram] }))).not.toContain("Original");
});
