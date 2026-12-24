import { createHmac, timingSafeEqual } from "node:crypto";

import { Feature } from "@prisma/client";
import { generateFileKey, uploadFromBuffer } from "@simple-post/sdk";
import { detectMediaType } from "@simple-post/sdk/media-types";
import { z } from "zod";

import { env } from "@/lib/env";
import { hasFeature } from "@/lib/features";
import { getAppBaseUrl } from "@/lib/mcp/config";
import { WEB_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import { readBounded } from "@/lib/photo-video/preview-chunk";
import { prisma } from "@/lib/prisma";

import { draftPhotos } from "./video-preview";
import { readEditor } from "./workspace";

type Editor = Awaited<ReturnType<typeof readEditor>>;

function writable(editor: Editor) {
  return (
    !editor.committing && !editor.remotelyChanged && !["published", "pending", "failed"].includes(editor.status ?? "")
  );
}

const ticket = z.object({
  sessionId: z.string().uuid(),
  revision: z.coerce.number().int().nonnegative(),
  expires: z.coerce.number().int().positive(),
  key: z.string().min(1).max(256),
});

function sign({ sessionId, revision, expires, key }: z.infer<typeof ticket>) {
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(JSON.stringify(["draft-mp4-v1", sessionId, revision, expires, key]))
    .digest("base64url");
}

// Issued only by the posts:write working-copy update, never by the session reader.
export function draftUploadMeta(userId: string, editor: Editor) {
  if (!writable(editor) || draftPhotos(editor.content, userId).length === 0) return;
  const { sessionId, revision } = editor;
  const key = generateFileKey(userId, "photo-video.mp4");
  const expires = Date.now() + 5 * 60_000;
  const sig = sign({ sessionId, revision, expires, key });
  const params = new URLSearchParams({ sessionId, revision: String(revision), expires: String(expires), key, sig });
  return { draftVideoUpload: getAppBaseUrl() + "/mcp-ui/draft-video?" + params };
}

export async function uploadDraftVideo(request: Request) {
  const params = new URL(request.url).searchParams;
  const parsed = ticket.safeParse(Object.fromEntries(params));
  if (!parsed.success || parsed.data.expires <= Date.now()) return;
  const expected = Buffer.from(sign(parsed.data));
  const supplied = Buffer.from(params.get("sig") ?? "");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return;
  const { key, sessionId, revision } = parsed.data;
  const session = await prisma.postEditorSession.findFirst({
    where: { id: sessionId, revision, expiresAt: { gt: new Date() }, committing: false },
    select: { userId: true },
  });
  if (!session) return;
  const { userId } = session;
  if (!(await hasFeature(userId, Feature.VIDEO_EDITOR)) || !(await hasFeature(userId, Feature.PLUGIN_EXTENSIONS)))
    return;
  const editor = await readEditor(userId, sessionId);
  if (!writable(editor) || editor.revision !== revision) return;
  if (
    request.headers.get("content-type") !== "video/mp4" ||
    Number(request.headers.get("content-length")) > WEB_UPLOAD_MAX_BYTES
  )
    return;
  const bytes = await readBounded(request, WEB_UPLOAD_MAX_BYTES);
  if (detectMediaType(bytes) !== "video/mp4") return;
  // The cleanup queue's unique key also makes this a single-use upload. Never overwrite an attached object.
  const claim = await prisma.storageDeletion.createMany({
    data: [{ key, userId, dueAt: new Date(Date.now() + 24 * 60 * 60_000) }],
    skipDuplicates: true,
  });
  if (!claim.count) return;
  const url = await uploadFromBuffer(bytes, key, "video/mp4");
  return { url };
}
