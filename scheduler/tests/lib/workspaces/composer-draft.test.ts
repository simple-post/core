import {
  defaultPlannedTime,
  sameJson,
  workspaceDraftFromPost,
  workspaceVariantsFromDraft,
} from "@/components/workspaces/composer-draft";
import type { FileInfo, Item } from "@/components/workspaces/types";
import type { Variant } from "@/lib/workspaces/contracts";

const W = "ws1";
const files: FileInfo[] = [
  { id: "img", filename: "a.png", mime: "image/png", size: 10 },
  { id: "vid", filename: "b.mp4", mime: "video/mp4", size: 20 },
  { id: "thumb", filename: "t.jpg", mime: "image/jpeg", size: 5 },
];
const accounts = [
  { id: "x1", platform: "x", platformAccountId: "px1", displayName: "X One", username: "xone" },
  { id: "li1", platform: "linkedin", platformAccountId: "pli1", displayName: "LinkedIn", username: null },
  { id: "yt1", platform: "youtube", platformAccountId: "pyt1", displayName: "Channel", username: null },
  { id: "ig1", platform: "instagram", platformAccountId: "pig1", displayName: null, username: "insta" },
];

function variant(accountId: string, platform: Variant["platform"], changes: Partial<Variant> = {}): Variant {
  const account = accounts.find((item) => item.id === accountId)!;
  return {
    platform,
    caption: "Hello team",
    accountId,
    destination: { label: account.displayName ?? account.username!, platformAccountId: account.platformAccountId },
    fileIds: ["img"],
    options: {},
    ...changes,
  };
}

function post(variants: Variant[], changes: Partial<Item> = {}): Item {
  return {
    id: "post1",
    title: "Launch",
    plannedAt: "2030-01-02T10:00:00.000Z",
    quotePostId: null,
    repost: null,
    variants,
    ownerId: "owner",
    dueAt: null,
    stateId: "draft",
    revision: 7,
    currentReviewId: null,
    deliveredAt: null,
    reviews: [],
    events: [],
    ...changes,
  };
}

function roundTrip(item: Item, edit?: (draft: ReturnType<typeof workspaceDraftFromPost>) => void) {
  const draft = workspaceDraftFromPost(W, files, item);
  edit?.(draft);
  return workspaceVariantsFromDraft({ workspaceId: W, files, draft, accounts, previous: item.variants });
}

it("loads matching variants as common content without per-account overrides", () => {
  const item = post([variant("li1", "linkedin"), variant("ig1", "instagram")]);
  const draft = workspaceDraftFromPost(W, files, item);

  expect(draft.message).toBe("Hello team");
  expect(draft.media.map((media) => media.id)).toEqual(["img"]);
  expect(draft.media[0].url).toBe(`/api/v1/workspaces/${W}/files/img`);
  expect(draft.selectedAccountIds).toEqual(["li1", "ig1"]);
  expect(draft.accountOverrides).toEqual({});
  expect(draft.planning).toEqual({ mode: "schedule", ownerId: "owner", dueAt: "", baseRevision: 7 });
});

it("keeps a differing account as a per-account override", () => {
  const item = post([variant("li1", "linkedin"), variant("ig1", "instagram", { caption: "Insta only", fileIds: [] })]);
  const draft = workspaceDraftFromPost(W, files, item);

  expect(draft.accountOverrides).toEqual({ ig1: { enabled: true, message: "Insta only", media: [] } });
});

it("returns unchanged variants exactly as saved so an approval stays valid", () => {
  const item = post([
    variant("x1", "x", { thread: [{ message: "Second", fileIds: [] }] }),
    variant("ig1", "instagram", { caption: "Different", options: { placement: "story" } }),
    { platform: "threads", caption: "Planned", accountId: null, destination: null, fileIds: [], options: {} },
    variant("yt1", "youtube", { fileIds: ["vid"], thumbnailFileId: "thumb", options: { title: "Video" } }),
  ]);

  const variants = roundTrip(item);

  expect(variants).toHaveLength(4);
  variants.forEach((saved, index) => expect(saved).toBe(item.variants[index]));
});

it("applies common edits to every account that does not override them", () => {
  const item = post([variant("li1", "linkedin"), variant("ig1", "instagram", { caption: "Insta only" })]);

  const variants = roundTrip(item, (draft) => {
    draft.message = "Updated";
  });

  expect(variants.map((saved) => saved.caption)).toEqual(["Updated", "Insta only"]);
  expect(variants[1]).toBe(item.variants[1]);
});

it("adds a newly selected account after the saved ones with its connected identity", () => {
  const item = post([variant("li1", "linkedin")]);

  const variants = roundTrip(item, (draft) => {
    draft.selectedAccountIds = ["x1", "li1"];
  });

  expect(variants.map((saved) => saved.accountId)).toEqual(["li1", "x1"]);
  expect(variants[1]).toMatchObject({
    platform: "x",
    caption: "Hello team",
    fileIds: ["img"],
    destination: { label: "X One", platformAccountId: "px1" },
  });
});

it("stores a workspace thumbnail as a library file and other options as given", () => {
  const item = post([variant("yt1", "youtube", { fileIds: ["vid"], thumbnailFileId: "thumb" })]);
  const draft = workspaceDraftFromPost(W, files, item);
  expect(draft.accountOptions.yt1).toEqual({ thumbnailUrl: `/api/v1/workspaces/${W}/files/thumb` });

  draft.accountOptions = { yt1: { thumbnailUrl: `/api/v1/workspaces/${W}/files/new`, title: "Title" } };
  const [saved] = workspaceVariantsFromDraft({ workspaceId: W, files, draft, accounts, previous: item.variants });

  expect(saved.thumbnailFileId).toBe("new");
  expect(saved.options).toEqual({ title: "Title" });
});

it("gives the common thread only to platforms that publish threads", () => {
  const variants = workspaceVariantsFromDraft({
    workspaceId: W,
    files,
    accounts,
    draft: {
      message: "Start",
      media: [],
      thread: [
        { message: "Next", media: [{ id: "img", url: "https://cdn/img", type: "image", filename: "a", size: 1 }] },
      ],
      selectedAccountIds: ["x1", "li1"],
      accountOptions: {},
      accountOverrides: {},
    },
  });

  expect(variants[0].thread).toEqual([{ message: "Next", fileIds: ["img"] }]);
  expect(variants[1].thread).toBeUndefined();
});

it("plans a new post on the chosen calendar day", () => {
  const now = new Date(2030, 0, 1, 9, 30);
  expect(defaultPlannedTime(new Date(2030, 0, 5), now)).toBe("2030-01-05T10:30");
  expect(defaultPlannedTime(undefined, now)).toBe("2030-01-02T10:30");
});

it("compares JSON values regardless of key order", () => {
  expect(sameJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
  expect(sameJson({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(sameJson([1, 2], [2, 1])).toBe(false);
});
