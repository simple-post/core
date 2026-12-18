import { createHmac } from "node:crypto";

import { variantMedia, workspaceThread } from "@/components/workspaces/media";
import { prisma } from "@/lib/prisma";
import { NotFoundError } from "@/lib/utils/errors";
import { variantSchema, variantFileIds } from "@/lib/workspaces/contracts";
import { releaseFile } from "@/lib/workspaces/files";
import type { AccountOptionsMap, AccountOverridesMap, MediaFile, ThreadSegment } from "@/types";

import { resolveShare } from "./service";

function signature(token: string, fileId: string) {
  return createHmac("sha256", token).update(fileId).digest("base64url");
}

export async function sharedFile(params: URLSearchParams) {
  const id = params.get("id"),
    fileId = params.get("file");
  if (!id || !fileId) throw new NotFoundError();
  const share = await resolveShare({ id });
  if (!share.teamPostId || !share.teamPost || signature(share.token, fileId) !== params.get("sig"))
    throw new NotFoundError();
  const post = await prisma.teamPost.findUniqueOrThrow({ where: { id: share.teamPostId }, select: { variants: true } });
  if (
    !variantSchema
      .array()
      .parse(post.variants)
      .flatMap((variant) => variantFileIds(variant))
      .includes(fileId)
  )
    throw new NotFoundError();
  return releaseFile(share.teamPost.workspaceId, fileId);
}

function media(files: MediaFile[] = []) {
  return files.map(({ id, type, url, thumbnailUrl, filename, size, altText }) => ({
    id,
    type,
    url,
    thumbnailUrl,
    filename,
    size,
    altText,
  }));
}
function thread(segments: ThreadSegment[] = []) {
  return segments.map((segment) => ({ message: segment.message, media: media(segment.media) }));
}
function options({
  placement,
  title,
  description,
  link,
  thumbnailUrl,
  photoCoverIndex,
}: AccountOptionsMap[string] = {}) {
  return { placement, title, description, link, thumbnailUrl, photoCoverIndex };
}

export async function readPreview(token: string) {
  const share = await resolveShare({ token });
  const { name, permission } = share;
  if (share.postId) {
    const post = await prisma.post.findFirst({
      where: { id: share.postId, userId: share.creatorId, workspaceReviewId: null },
      select: {
        message: true,
        thread: true,
        media: true,
        accountOverrides: true,
        accountOptions: true,
        accounts: { select: { id: true, platform: true, displayName: true, username: true } },
      },
    });
    if (!post) throw new NotFoundError();
    const overrides = post.accountOverrides as AccountOverridesMap | null;
    const settings = post.accountOptions as AccountOptionsMap | null;
    // Only expose the effective content for each destination, never unused drafts or account metadata.
    const variants = post.accounts.map(({ id, platform, displayName, username }) => {
      const override = overrides?.[id];
      return {
        platform,
        displayName,
        username,
        message: override?.message ?? post.message,
        media: media(override?.media ?? (post.media as MediaFile[])),
        thread: thread(override?.thread ?? (post.thread as ThreadSegment[] | null) ?? []),
        options: options(settings?.[id]),
      };
    });
    const fallback =
      variants.length > 0
        ? null
        : {
            message: post.message,
            media: media(post.media as MediaFile[]),
            thread: thread((post.thread as ThreadSegment[] | null) ?? []),
          };
    return { name, permission, variants, fallback, revision: null, approved: false };
  }
  if (!share.teamPostId) throw new NotFoundError();
  const post = await prisma.teamPost.findUniqueOrThrow({ where: { id: share.teamPostId }, include: { state: true } });
  const saved = variantSchema.array().parse(post.variants);
  const rows = await prisma.teamFile.findMany({
    where: { workspaceId: post.workspaceId, id: { in: saved.flatMap((variant) => variantFileIds(variant)) } },
    select: { id: true, mime: true, size: true, filename: true },
  });
  const files = rows.map((file) => ({
    ...file,
    url:
      "/api/public-preview-media?" +
      new URLSearchParams({ id: share.id, file: file.id, sig: signature(token, file.id) }),
  }));
  const variants = saved.map((v) => ({
    platform: v.platform,
    displayName: v.destination?.label ?? v.platform,
    username: null,
    message: v.caption,
    media: variantMedia(post.workspaceId, files, v),
    thread: workspaceThread(post.workspaceId, files, v),
    options: options({ ...v.options, thumbnailUrl: files.find((f) => f.id === v.thumbnailFileId)?.url }),
  }));
  return {
    name,
    permission,
    variants,
    fallback: null,
    revision: post.revision,
    approved: post.state.kind === "approved" || !!post.deliveredAt,
  };
}
export type SharedPreview = Awaited<ReturnType<typeof readPreview>>;
