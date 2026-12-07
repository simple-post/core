import { recordWorkspaceReviewDecision } from "@/lib/observability/telemetry";
import { prisma } from "@/lib/prisma";
import { sendNotificationEmail } from "@/lib/resend/notification-email";
import {
  notifyReviewActivity,
  renderReviewEmail,
  reviewEmailRecipientIds,
  reviewEmailUrls,
} from "@/lib/workspaces/review-notifications";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    teamEvent: { findMany: jest.fn(), updateMany: jest.fn() },
    teamPost: { findFirst: jest.fn() },
    teamReview: { findFirst: jest.fn() },
  },
}));
jest.mock("@/lib/resend/notification-email", () => ({ sendNotificationEmail: jest.fn() }));
jest.mock("@/lib/observability/telemetry", () => ({ recordWorkspaceReviewDecision: jest.fn() }));

const member = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId,
  approver: false,
  reviewEmails: true,
  user: { email: `${userId}@example.com`, emailVerified: true },
  ...overrides,
});
const post = (state = "review") => ({
  id: "post",
  title: "Winter launch",
  ownerId: "designer",
  state: { kind: state },
  workspace: {
    name: "Studio",
    creatorId: "owner",
    members: [
      member("owner", { approver: true }),
      member("founder", { approver: true }),
      member("writer"),
      member("designer"),
      member("muted", { approver: true, reviewEmails: false }),
    ],
  },
  events: [{ actorId: "writer" }],
});
const event = (kind: string, actorId: string, body = "") => ({
  id: `event-${kind}`,
  postId: "post",
  actorId,
  actorName: actorId === "founder" ? "Founder" : "Writer",
  kind,
  body,
  reviewId: "review",
  createdAt: new Date(),
  notifiedAt: null,
});
const requestedAt = new Date("2026-12-07T10:00:00Z");
const decidedAt = new Date("2026-12-07T12:30:00Z");

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(prisma.teamEvent.updateMany).mockResolvedValue({ count: 1 });
  jest.mocked(prisma.teamPost.findFirst).mockResolvedValue(post() as never);
  jest
    .mocked(prisma.teamReview.findFirst)
    .mockResolvedValue({ requestedBy: "writer", requestedAt, decidedAt: null } as never);
  jest.mocked(sendNotificationEmail).mockResolvedValue("provider-id");
});

function recipients() {
  return jest.mocked(sendNotificationEmail).mock.calls.map(([message]) => message.to);
}

it("emails approvers who opted in when a post is submitted, never the submitter", async () => {
  jest.mocked(prisma.teamEvent.findMany).mockResolvedValue([event("submitted", "writer")] as never);
  expect(await notifyReviewActivity("studio", "post")).toBe(2);
  expect(recipients().sort()).toEqual(["founder@example.com", "owner@example.com"]);
  const [message, key] = jest.mocked(sendNotificationEmail).mock.calls[0]!;
  expect(message.subject).toBe("Review requested: Winter launch");
  expect(message.text).toContain("/posts/post?workspace=studio");
  expect(message.text).toContain("/workspaces/settings?workspace=studio#notifications");
  expect(key).toMatch(/^workspace-review\/event-submitted\/(owner|founder)$/);
  expect(prisma.teamEvent.updateMany).toHaveBeenCalledWith({
    where: { id: "event-submitted", notifiedAt: null },
    data: { notifiedAt: expect.any(Date) },
  });
});

it("tells the author, post owner and publishing owner about an approval and records time to decision", async () => {
  jest.mocked(prisma.teamEvent.findMany).mockResolvedValue([event("approved", "founder")] as never);
  jest
    .mocked(prisma.teamReview.findFirst)
    .mockResolvedValue({ requestedBy: "writer", requestedAt, decidedAt } as never);
  await notifyReviewActivity("studio", "post");
  expect(recipients().sort()).toEqual(["designer@example.com", "owner@example.com", "writer@example.com"]);
  expect(recordWorkspaceReviewDecision).toHaveBeenCalledWith("approved", requestedAt, decidedAt);
  const owner = jest.mocked(sendNotificationEmail).mock.calls.find(([message]) => message.to === "owner@example.com");
  expect(owner?.[0].text).toContain("you can now schedule the approved version");
});

it("quotes requested changes to the author without the publishing owner", async () => {
  jest
    .mocked(prisma.teamEvent.findMany)
    .mockResolvedValue([event("changes", "founder", "Crop the <b>first</b> image")] as never);
  await notifyReviewActivity("studio", "post");
  expect(recipients().sort()).toEqual(["designer@example.com", "writer@example.com"]);
  const [message] = jest.mocked(sendNotificationEmail).mock.calls[0]!;
  expect(message.subject).toBe("Changes requested: Winter launch");
  expect(message.html).toContain("Crop the &lt;b&gt;first&lt;/b&gt; image");
});

it("skips events another request already claimed", async () => {
  jest.mocked(prisma.teamEvent.findMany).mockResolvedValue([event("comment", "writer", "Ready?")] as never);
  jest.mocked(prisma.teamEvent.updateMany).mockResolvedValue({ count: 0 });
  expect(await notifyReviewActivity("studio", "post")).toBe(0);
  expect(sendNotificationEmail).not.toHaveBeenCalled();
});

it("keeps the committed command successful when the provider fails", async () => {
  jest.mocked(prisma.teamEvent.findMany).mockResolvedValue([event("submitted", "writer")] as never);
  jest.mocked(sendNotificationEmail).mockRejectedValueOnce(new Error("provider down"));
  expect(await notifyReviewActivity("studio", "post")).toBe(1);
  jest.mocked(prisma.teamEvent.findMany).mockRejectedValue(new Error("db down"));
  expect(await notifyReviewActivity("studio", "post")).toBe(0);
});

it("only looks at recent, unclaimed review events for the post", async () => {
  jest.mocked(prisma.teamEvent.findMany).mockResolvedValue([]);
  await notifyReviewActivity("studio", "post");
  expect(prisma.teamEvent.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        postId: "post",
        kind: { in: ["submitted", "approved", "changes", "comment"] },
        notifiedAt: null,
        createdAt: { gte: expect.any(Date) },
      },
    }),
  );
});

describe("reviewEmailRecipientIds", () => {
  const base = {
    actorId: "writer",
    approverIds: ["owner", "founder"],
    creatorId: "owner",
    ownerId: "designer",
    requestedBy: "writer",
    participantIds: ["writer", "copy"],
  };

  it("sends comments to people involved, and approvers only while the post is in review", () => {
    expect(reviewEmailRecipientIds({ ...base, kind: "comment", inReview: false }).sort()).toEqual(["copy", "designer"]);
    expect(reviewEmailRecipientIds({ ...base, kind: "comment", inReview: true }).sort()).toEqual([
      "copy",
      "designer",
      "founder",
      "owner",
    ]);
  });
});

it("escapes names and builds absolute links", () => {
  const urls = reviewEmailUrls("studio one", "post/1");
  expect(urls.postUrl).toMatch(/^https?:\/\/.+\/posts\/post%2F1\?workspace=studio\+one$/);
  const email = renderReviewEmail({
    kind: "comment",
    actorName: "<script>",
    body: "",
    workspaceName: "Studio\nTwo",
    postTitle: "Launch",
    ...urls,
    isOwner: false,
  });
  expect(email.subject).toBe("New comment on Launch");
  expect(email.html).not.toContain("<script>");
  expect(email.text).toContain("Studio Two");
});
