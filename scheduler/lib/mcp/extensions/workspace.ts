import { randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";
import { canFitImageIssue } from "@simple-post/sdk/image-fit";
import { z } from "zod";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { requireBigBang } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { validationDisplay } from "@/lib/i18n/validation-display";
import { keepFittedMedia, tagPostContent } from "@/lib/link-utm/apply";
import { normalizeLinkUtm, linkUtmDraftFromStored } from "@/lib/link-utm/schema";
import type { McpToolAuthContext } from "@/lib/mcp/server";
import { listAccounts } from "@/lib/mcp/tools/accounts";
import { createPost, inspectPosts } from "@/lib/mcp/tools/posts";
import { getSchedule } from "@/lib/mcp/tools/schedule";
import { hasOnboardingPost } from "@/lib/onboarding/state";
import { localDateTime, scheduledInstant } from "@/lib/posting/local-date-time";
import { repeatPlan, type StoredRepeatRule } from "@/lib/posting/repeat-dates";
import { executePostUpdate } from "@/lib/posting/update-post";
import { readPublishingPreferences, timeZoneSchema } from "@/lib/preferences/publishing";
import { prisma } from "@/lib/prisma";
import { getUserRepostSettings, normalizeRepostSettings } from "@/lib/repost/settings";
import { isBigBangEnabled } from "@/lib/scheduling/access";
import {
  distinctPlatforms,
  originalScheduleFromPost,
  platformTimesFromSchedules,
  publishedAccountIds,
  resolveScheduleTimes,
  splitWallTime,
} from "@/lib/scheduling/per-platform-times";
import { publishingAccountOptions, restoreReelPreferences } from "@/lib/scheduling/web-options";
import { ApiError, BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";
import { assertStorageAvailable, queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { hasDocumentMedia } from "@/lib/validation/document-content";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { externalPostListFilter, assertSupportedAccounts, assertSupportedPost } from "@/lib/youtube/api-access";
import type { SocialPost } from "@/types";

import {
  advancedEditorFields,
  editorContentSchema,
  standardThreadSchema,
  type AdvancedEditorField,
  type EditorContent,
  type proposalSchema,
  type sessionCommitSchema,
  type sessionUpdateSchema,
  type sessionValidationSchema,
} from "./contracts";

export const workspaceInputSchema = z.object({
  view: z.enum(["day", "week", "month"]).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  timeZone: timeZoneSchema.optional(),
  status: z.enum(["drafts", "scheduled", "posted", "failed"]).default("drafts"),
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(100).optional(),
  categoryId: z.string().min(1).max(100).optional(),
});

export async function loadWorkspace(
  userId: string,
  input: z.infer<typeof workspaceInputSchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
) {
  const preferences = await readPublishingPreferences(userId, true);
  const [schedule, accounts, posts, sessions, hasPost, postCounts] = await Promise.all([
    getSchedule(
      userId,
      {
        view: input.view ?? preferences.calendarView,
        date: input.date,
        timeZone: input.timeZone ?? preferences.timeZone,
        categoryId: input.categoryId,
      },
      access,
    ),
    listAccounts(userId, null, { canEdit: true }),
    inspectPosts(
      userId,
      { status: input.status, page: input.page, limit: input.limit ?? 25, categoryId: input.categoryId },
      access,
    ),
    prisma.postEditorSession.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: { id: true, postId: true, payload: true, updatedAt: true, revision: true, committing: true },
    }),
    hasOnboardingPost(userId),
    new PostsModel(userId, await externalPostListFilter(userId)).getPostCounts({ category: input.categoryId }),
  ]);
  return {
    kind: "workspace" as const,
    categoryId: input.categoryId ?? null,
    preferences,
    schedule,
    accounts: accounts.accounts,
    hasPost,
    posts,
    postCounts,
    recovery: sessions
      .filter((session) =>
        editorContentSchema
          .parse(session.payload)
          .accountIds.every((id) => accounts.accounts.some((account) => account.accountId === id)),
      )
      .map((session) => ({
        id: session.id,
        postId: session.postId,
        message: editorContentSchema.parse(session.payload).message.slice(0, 100),
        updatedAt: session.updatedAt.toISOString(),
        revision: session.revision,
        committing: session.committing,
      })),
  };
}

function withoutAdvanced(content: EditorContent) {
  return Object.fromEntries(
    Object.entries(content).filter(([field]) => !Object.hasOwn(advancedEditorFields, field)),
  ) as Omit<EditorContent, AdvancedEditorField>;
}

const editableRepeat = ({ unit, interval, count, until }: StoredRepeatRule): EditorContent["repeat"] => ({
  unit,
  interval,
  count,
  ...(until && { until }),
});

async function scheduleAccounts(userId: string, ids: string[]) {
  return prisma.connectedAccount.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, platform: true },
  });
}

/** The saved BIGBANG settings, so the editor never hides something that would be published. */
async function advancedContent(userId: string, post: SocialPost, timeZone: string): Promise<Partial<EditorContent>> {
  const utm = linkUtmDraftFromStored(post.utm);
  const { firstCommentEnabled, firstCommentText, firstCommentDelayMinutes, categoryId, repeatRule } = post;
  const schedules = post.accountSchedules ?? [];
  const settings: Partial<EditorContent> = {
    ...(utm && { utm }),
    ...((firstCommentEnabled || firstCommentText) && {
      firstComment: {
        enabled: Boolean(firstCommentEnabled),
        text: firstCommentText ?? "",
        delayMinutes: firstCommentDelayMinutes ?? 0,
      },
    }),
    ...(categoryId && { categoryId }),
    ...(repeatRule && { repeat: editableRepeat(repeatRule) }),
  };
  if ((Object.keys(settings).length === 0 && schedules.length === 0) || !(await isBigBangEnabled(userId))) return {};
  if (schedules.length > 0 && post.scheduledFor) {
    const { perPlatform, platformTimes } = platformTimesFromSchedules(
      await scheduleAccounts(userId, post.accountIds),
      schedules,
      timeZone,
    );
    if (perPlatform) {
      settings.platformTimes = platformTimes;
      settings.plannedSchedule = { localTime: localDateTime(post.scheduledFor, timeZone), timeZone };
    }
  }
  return settings;
}

/** The delivery times of a commit, in the shape the web composer submits. */
async function plannedTimes(
  userId: string,
  post: SocialPost,
  content: EditorContent,
  scheduledFor: string,
  input: Pick<z.infer<typeof sessionCommitSchema>, "scheduledFor" | "scheduledLocal" | "timeZone">,
) {
  const timeZone =
    content.plannedSchedule?.timeZone ?? (input.timeZone ? timeZoneSchema.parse(input.timeZone) : undefined);
  const accounts = content.platformTimes && timeZone ? await scheduleAccounts(userId, content.accountIds) : [];
  const wall = timeZone ? localDateTime(new Date(scheduledFor), timeZone) : "";
  // Choosing a time that no platform has, although each has one, replaces them with one shared time.
  const shared =
    !!content.platformTimes &&
    distinctPlatforms(accounts).every((platform) => content.platformTimes?.[platform]) &&
    !Object.values(content.platformTimes).includes(wall);
  if (content.platformTimes && timeZone && !shared) {
    const { date, time } = splitWallTime(wall);
    const resolved = resolveScheduleTimes({
      accounts,
      perPlatform: true,
      platformTimes: content.platformTimes,
      scheduledDate: date,
      scheduledTime: time,
      lockedAccountIds: publishedAccountIds(post),
      original: originalScheduleFromPost(accounts, post.accountSchedules, post.scheduledFor, timeZone),
      timeZone,
    });
    if (resolved.kind === "invalid")
      throw new BadRequestError(serverMessage("Choose a future publication time before continuing."));
    return resolved.kind === "staggered"
      ? { first: resolved.earliest, fields: { accountSchedules: resolved.accountSchedules }, timeZone }
      : { first: resolved.scheduledFor, fields: { scheduledFor: resolved.scheduledFor.toISOString() }, timeZone };
  }
  // The editor echoes the earliest delivery even for a text-only edit.
  // Omit that unchanged time so the update planner keeps each destination's time.
  const unchanged =
    content.platformTimes === undefined &&
    post.accountSchedules?.length &&
    post.scheduledFor &&
    (input.scheduledFor
      ? post.scheduledFor.getTime() === Date.parse(scheduledFor)
      : localDateTime(post.scheduledFor, timeZoneSchema.parse(input.timeZone)) === input.scheduledLocal);
  return { first: new Date(scheduledFor), fields: unchanged ? {} : { scheduledFor }, timeZone };
}

/** An absent field keeps what the post has stored. */
function advancedUpdate({ utm, firstComment, categoryId }: EditorContent) {
  return {
    ...(utm !== undefined && { utm: normalizeLinkUtm(utm) }),
    ...(firstComment && {
      firstComment: {
        enabled: firstComment.enabled,
        text: firstComment.text.trim(),
        delayMinutes: Math.round(firstComment.delayMinutes),
      },
    }),
    ...(categoryId !== undefined && { categoryId }),
  };
}

export async function startEditor(userId: string, postId?: string) {
  const preferences = await readPublishingPreferences(userId, true);
  const post = postId ? await new PostsModel(userId).getPostById(postId, true) : null;
  if (postId && !post) throw new NotFoundError(serverMessage("That post is no longer available."));
  const editable =
    !post ||
    post.status === "draft" ||
    (post.status === "scheduled" && !!post.scheduledFor && post.scheduledFor > new Date());
  if (!editable)
    throw new ConflictError(serverMessage("This post cannot be edited. Inspect its results in SimplePost."));
  const accounts = await listAccounts(userId, null, { canEdit: true });
  const content = editorContentSchema.parse(
    post
      ? {
          message: post.message,
          accountIds: post.accountIds,
          media: post.media,
          thread: post.thread ?? [],
          accountOverrides: post.accountOverrides ?? {},
          accountOptions: post.accountOptions ?? {},
          quotePostId: post.quotePostId ?? null,
          repost: normalizeRepostSettings({ enabled: post.repostEnabled, delayHours: post.repostDelayHours }),
          ...(await advancedContent(userId, post, preferences.timeZone)),
        }
      : {
          message: "",
          repost: await getUserRepostSettings(userId),
          accountIds:
            accounts.accounts.length === 1
              ? [accounts.accounts[0].accountId]
              : preferences.defaultAccountIds.filter((id) => accounts.accounts.some((a) => a.accountId === id)),
        },
  );
  const session = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    if ((await tx.postEditorSession.count({ where: { userId, expiresAt: { gt: new Date() } } })) >= 500)
      throw new ConflictError(serverMessage("You have too many active working copies. Reuse one from the workspace."));
    await assertStorageAvailable(tx, userId, content);
    await queueStorageDeletion(tx, userId, content);
    return tx.postEditorSession.create({
      data: {
        id: randomUUID(),
        userId,
        postId: post?.id,
        baseUpdatedAt: post?.updatedAt,
        payload: json(content),
        expiresAt: expiry(),
      },
    });
  });
  return editorResult(session, post);
}

function json(value: unknown): Prisma.InputJsonValue {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Normalize Dates and undefined for Prisma JSON.
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
function expiry() {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
}
function editorResult(
  session: {
    id: string;
    postId: string | null;
    baseUpdatedAt: Date | null;
    revision: number;
    payload: unknown;
    proposal: unknown;
    committing: boolean;
  },
  post?: SocialPost | null,
) {
  return {
    kind: "editor" as const,
    sessionId: session.id,
    postId: session.postId,
    baseUpdatedAt: session.baseUpdatedAt?.toISOString() ?? null,
    revision: session.revision,
    content: editorContentSchema.parse(session.payload),
    proposal: session.proposal,
    committing: session.committing,
    status: post?.status ?? "new",
    scheduledFor: post?.scheduledFor?.toISOString() ?? null,
    // A staggered post can still be edited after some accounts published. Their times are final.
    publishedAccountIds: [...publishedAccountIds(post ?? null)],
  };
}
async function checkSavedSession(userId: string, session: { postId: string | null; payload: unknown }) {
  const content = editorContentSchema.parse(session.payload);
  await assertSupportedAccounts(userId, content.accountIds);
  if (content.quotePostId) await assertSupportedPost(userId, content.quotePostId);
  if (session.postId) await assertSupportedPost(userId, session.postId);
}
export async function readEditor(userId: string, sessionId: string) {
  const session = await prisma.postEditorSession.findFirst({
    where: { id: sessionId, userId, expiresAt: { gt: new Date() } },
  });
  if (!session)
    throw new NotFoundError(serverMessage("This working copy expired or is unavailable. Open the saved draft again."));
  await checkSavedSession(userId, session);
  const post = session.postId ? await new PostsModel(userId).getPostById(session.postId, true) : null;
  const editor = editorResult(session, post);
  const repost =
    editor.content.repost ??
    (post
      ? normalizeRepostSettings({ enabled: post.repostEnabled, delayHours: post.repostDelayHours })
      : await getUserRepostSettings(userId));
  // Access can end while a working copy is open. The saved post keeps its settings.
  const advanced =
    Object.keys(advancedEditorFields).some((field) => Object.hasOwn(editor.content, field)) &&
    !(await isBigBangEnabled(userId));
  return {
    ...editor,
    content: { ...((advanced ? withoutAdvanced(editor.content) : editor.content) as EditorContent), repost },
    remotelyChanged: !!post && post.updatedAt.toISOString() !== session.baseUpdatedAt?.toISOString(),
  };
}
export async function updateEditor(userId: string, input: z.infer<typeof sessionUpdateSchema>) {
  if (hasDocumentMedia(input.content)) {
    await requireBigBang(userId);
  }
  const updated = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    await assertStorageAvailable(tx, userId, input.content);
    await queueStorageDeletion(tx, userId, input.content);
    return tx.postEditorSession.updateMany({
      where: {
        id: input.sessionId,
        userId,
        revision: input.expectedRevision,
        committing: false,
        expiresAt: { gt: new Date() },
      },
      data: {
        payload: json(input.content),
        revision: { increment: 1 },
        proposal: Prisma.DbNull,
        expiresAt: expiry(),
      },
    });
  });
  if (!updated.count)
    throw new ConflictError(
      serverMessage("This working copy changed or a save is in progress. Reload it without discarding your changes."),
    );
  return readEditor(userId, input.sessionId);
}
export async function proposeEdit(userId: string, input: z.infer<typeof proposalSchema>) {
  if (hasDocumentMedia(input.patch)) {
    await requireBigBang(userId);
  }
  // Proposals never update the saved post or scratch content.
  const updated = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    await assertStorageAvailable(tx, userId, input.patch);
    await queueStorageDeletion(tx, userId, input.patch);
    return tx.postEditorSession.updateMany({
      where: {
        id: input.sessionId,
        userId,
        revision: input.expectedRevision,
        committing: false,
        expiresAt: { gt: new Date() },
      },
      data: {
        proposal: json({ patch: input.patch, explanation: input.explanation, revision: input.expectedRevision }),
      },
    });
  });
  if (!updated.count)
    throw new ConflictError(serverMessage("The editor changed. Read its current revision before proposing an edit."));
  return readEditor(userId, input.sessionId);
}

export async function validateEditor(
  userId: string,
  { sessionId, expectedRevision, imageFit, imageSource, mediaPreflight }: z.infer<typeof sessionValidationSchema>,
) {
  const editor = await readEditor(userId, sessionId);
  if (editor.revision !== expectedRevision)
    throw new ConflictError(serverMessage("The editor changed. Validate its current revision."));
  if (editor.content.accountIds.length === 0) throw new Error("Choose at least one connected destination.");
  if (imageSource && !imageFit) throw new BadRequestError();
  const { message, accountIds } = editor.content;
  const { media, thread, accountOverrides, accountOptions } = imageSource ?? editor.content;
  if (hasDocumentMedia({ media, thread, accountOverrides })) {
    await requireBigBang(userId);
  }
  // Platforms count the links as they are published.
  const tagged = tagPostContent({ message, thread, accountOverrides }, normalizeLinkUtm(editor.content.utm));
  const { firstComment } = editor.content;
  const validation = await validatePostForAccounts({
    userId,
    accountIds,
    message: tagged.message,
    media,
    thread: tagged.thread,
    accountOverrides: tagged.accountOverrides,
    accountOptions: publishingAccountOptions(accountOptions),
    ...(firstComment?.enabled && { firstComment }),
    imageFit,
    checkAccountReadiness: !mediaPreflight,
  });
  if (imageFit) keepFittedMedia({ thread, accountOverrides }, tagged);
  const displayed = validationDisplay(validation);
  return {
    summary: displayed.summary,
    results: displayed.results,
    // Preserve fit eligibility before localizing provider messages.
    fittingIssues: [
      ...displayed.summary.errors.filter((_, index) => canFitImageIssue(validation.summary.errors[index])),
      ...displayed.summary.warnings.filter((_, index) => canFitImageIssue(validation.summary.warnings[index])),
    ],
    ...(imageFit && { fittedContent: { media, thread, accountOverrides, accountOptions } }),
  };
}

export async function commitEditor(userId: string, input: z.infer<typeof sessionCommitSchema>) {
  const session = await prisma.postEditorSession.findFirst({
    where: { id: input.sessionId, userId, expiresAt: { gt: new Date() } },
  });
  if (!session) throw new NotFoundError(serverMessage("This working copy is unavailable."));
  await checkSavedSession(userId, session);
  const scheduledFor =
    input.mode === "schedule"
      ? (input.scheduledFor ??
        (input.scheduledLocal
          ? scheduledInstant(input.scheduledLocal, timeZoneSchema.parse(input.timeZone))
          : undefined))
      : undefined;
  if (input.mode === "schedule" && !scheduledFor) throw new Error("Choose a future scheduling time.");
  const action = JSON.stringify({ mode: input.mode, scheduledFor, imageFit: input.imageFit });
  if (session.commitRevision === input.expectedRevision && session.commitMode === action && session.commitResult)
    return session.commitResult;
  if (session.revision !== input.expectedRevision || session.committing)
    throw new ConflictError(
      serverMessage("The editor changed or a save is in progress. Refresh before taking another action."),
    );
  const content = editorContentSchema.parse(session.payload);
  if (content.accountIds.length === 0) throw new Error("Connect and choose at least one destination before saving.");
  const publishingContent = {
    ...withoutAdvanced(content),
    accountOptions: publishingAccountOptions(content.accountOptions),
  };
  const claim = await prisma.postEditorSession.updateMany({
    where: { id: session.id, userId, revision: input.expectedRevision, committing: false },
    data: {
      committing: true,
      commitRevision: input.expectedRevision,
      commitMode: action,
      commitResult: Prisma.DbNull,
      expiresAt: expiry(),
    },
  });
  if (!claim.count) throw new ConflictError(serverMessage("A save is already in progress."));
  try {
    let postId = session.postId;
    // First save always creates a draft, including Publish now. A lost response reuses the same record.
    if (!postId) {
      const created = await createPost(
        userId,
        {
          ...publishingContent,
          thread: standardThreadSchema.parse(content.thread),
          accountOverrides: Object.fromEntries(
            Object.entries(content.accountOverrides).map(([id, override]) => [
              id,
              { ...override, thread: standardThreadSchema.optional().parse(override.thread) },
            ]),
          ),
          quotePostId: content.quotePostId ?? undefined,
          postingMode: "draft",
          imageFit: input.imageFit,
          idempotencyKey: `editor:${session.id}:first-draft`,
        },
        content.repost,
      );
      postId = created.post.id;
      session.postId = postId;
      const post = await new PostsModel(userId).getPostById(postId, true);
      if (!post) throw new NotFoundError(serverMessage("The saved draft could not be loaded."));
      session.baseUpdatedAt = post.updatedAt;
      await prisma.postEditorSession.update({
        where: { id: session.id },
        data: { postId, baseUpdatedAt: post.updatedAt },
      });
    }
    const current = await new PostsModel(userId).getPostById(postId, true);
    if (!current || current.updatedAt.toISOString() !== session.baseUpdatedAt?.toISOString())
      throw new ConflictError(
        serverMessage("The saved post changed. Your working copy is safe; reload and compare before saving."),
      );
    if (
      current.status !== "draft" &&
      !(current.status === "scheduled" && current.scheduledFor && current.scheduledFor > new Date())
    )
      throw new ConflictError(serverMessage("This post is publishing or no longer editable."));
    const times = scheduledFor ? await plannedTimes(userId, current, content, scheduledFor, input) : undefined;
    const result = await executePostUpdate(
      userId,
      postId,
      {
        ...publishingContent,
        ...advancedUpdate(content),
        expectedUpdatedAt: session.baseUpdatedAt?.toISOString(),
        postingMode: input.mode,
        ...times?.fields,
        ...(times &&
          content.repeat !== undefined &&
          repeatPlan(times.first, content.repeat, current.repeatRule, times.timeZone)),
        imageFit: input.imageFit,
      },
      undefined,
      true,
    );
    const saved = await new PostsModel(userId).getPostById(postId, true);
    if (!saved) throw new NotFoundError(serverMessage("The saved post could not be loaded."));
    const next = {
      ...session,
      committing: false,
      revision: session.revision + 1,
      baseUpdatedAt: saved.updatedAt,
      payload: json({
        ...content,
        media: saved.media,
        thread: saved.thread ?? [],
        accountOptions: restoreReelPreferences(content.accountOptions, saved.accountOptions ?? {}),
        accountOverrides: saved.accountOverrides ?? {},
        repost: normalizeRepostSettings({ enabled: saved.repostEnabled, delayHours: saved.repostDelayHours }),
        // Scheduling already created the repeats of a finite series. Saving again must not add more.
        ...(content.platformTimes && times?.fields.scheduledFor && { platformTimes: null }),
        ...(times && { repeat: saved.repeatRule ? editableRepeat(saved.repeatRule) : undefined }),
      }),
      proposal: null,
    };
    const response = {
      editor: editorResult(next, saved),
      outcome: result,
    };
    // Persist the receipt with the new revision: a replay sees either the claim or the complete receipt.
    await prisma.postEditorSession.update({
      where: { id: session.id },
      data: {
        committing: false,
        revision: next.revision,
        baseUpdatedAt: saved.updatedAt,
        payload: next.payload,
        proposal: Prisma.DbNull,
        expiresAt: expiry(),
        commitResult: json(response),
      },
    });
    return json(response);
  } catch (error) {
    // A publish attempt that may have reached a platform must never be automatically restarted.
    const post = session.postId ? await new PostsModel(userId).getPostById(session.postId, true) : null;
    const terminalPublish = input.mode === "now" && post && ["pending", "published", "failed"].includes(post.status);
    if (!terminalPublish)
      await prisma.postEditorSession.updateMany({ where: { id: session.id, userId }, data: { committing: false } });
    if (terminalPublish)
      throw new ApiError(
        serverMessage(
          "Publishing may have completed or partially failed. Refresh the post results in SimplePost; do not retry publishing this working copy.",
        ),
        409,
        "PUBLISH_OUTCOME_REQUIRES_REVIEW",
      );
    throw error;
  }
}
