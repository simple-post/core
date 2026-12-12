import { openAsBlob } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

import { isSlackTs, slackApi, slackChannel, SlackError, type SlackCredentials } from "./client";
import { SLACK_MAX_BYTES, slackText } from "./validation";

import { detectMediaType, EXTENSION_TO_TYPE, MAX_INSPECTABLE_IMAGE_BYTES } from "../../media-types";
import { record, type JsonRecord } from "../../social/shared";
import { resolveMediaPath } from "../../utils/media";

import type { Content, Media } from "../../types/post";

async function upload(c: SlackCredentials, item: Media, index: number) {
  const source = await resolveMediaPath(item);
  try {
    const file = await openAsBlob(source.path);
    if (file.size === 0 || file.size > SLACK_MAX_BYTES || (item.size !== undefined && item.size !== file.size))
      throw new SlackError(400);
    const detected = detectMediaType(new Uint8Array(await file.slice(0, 64).arrayBuffer()));
    const extension = Object.keys(EXTENSION_TO_TYPE).find((key) => EXTENSION_TO_TYPE[key] === detected);
    if (
      !extension ||
      !detected?.startsWith(item.type + "/") ||
      (item.type === "image" && file.size > MAX_INSPECTABLE_IMAGE_BYTES)
    )
      throw new SlackError(400);
    const filename = `attachment-${index + 1}.${extension}`;
    const res = await slackApi(c.botToken, "files.getUploadURLExternal", {
      filename,
      length: file.size,
      ...(item.type === "image" && item.caption && { alt_txt: item.caption }),
    });
    if (
      typeof res.upload_url !== "string" ||
      typeof res.file_id !== "string" ||
      !/^F[A-Z0-9]{5,31}$/u.test(res.file_id)
    )
      throw new SlackError(503);
    const url = new URL(res.upload_url);
    if (
      url.origin !== "https://files.slack.com" ||
      url.username ||
      url.password ||
      !url.pathname.startsWith("/upload/")
    )
      throw new SlackError(503);
    // This is a one-use signed upload URL. Do not send the bot token here.
    const response = await fetch(url, {
      method: "POST",
      body: file,
      headers: { "Content-Type": "application/octet-stream" },
      redirect: "error",
      signal: AbortSignal.timeout(180_000),
    });
    await response.body?.cancel();
    if (response.status !== 200) throw new SlackError(503);
    return { id: res.file_id, title: filename };
  } finally {
    await source.cleanup();
  }
}
function shareTimestamp(file: JsonRecord, c: SlackCredentials, threadTs?: string) {
  const shares = record(record(file.shares)[c.isPrivate ? "private" : "public"])[c.channelId];
  if (!Array.isArray(shares) || shares.length !== 1) return;
  const share = record(shares[0]);
  if (
    isSlackTs(share.ts) &&
    (threadTs
      ? share.thread_ts === threadTs && share.ts !== threadTs
      : !share.thread_ts || share.thread_ts === share.ts)
  )
    return share.ts;
}
export async function postSlackFiles(c: SlackCredentials, content: Content, threadTs?: string) {
  const files = [];
  try {
    for (const [index, item] of (content.media ?? []).entries()) files.push(await upload(c, item, index));
    // Uploading can take minutes. Verify privacy and membership again before sharing.
    await slackChannel(c);
  } catch (error) {
    if (error instanceof SlackError) throw error;
    throw new SlackError(503);
  }
  const result = await slackApi(c.botToken, "files.completeUploadExternal", {
    channel_id: c.channelId,
    ...(threadTs && { thread_ts: threadTs }),
    files,
    ...(content.text?.trim() && { initial_comment: slackText(content.text) }),
  });
  // Completion frequently returns only file IDs. File IDs aren't message
  // timestamps. Resolve the share in this channel, never post a second time.
  const confirmed = Array.isArray(result.files) ? result.files.map((entry) => record(entry)) : [];
  if (!files.every((file) => confirmed.some((entry) => entry.id === file.id))) throw new SlackError(0);
  const first = files[0].id;
  let ts = shareTimestamp(confirmed.find((file) => file.id === first)!, c, threadTs);
  if (ts) return ts;
  for (const delay of [0, 500, 1500]) {
    if (delay) await wait(delay);
    try {
      const info = await slackApi(c.botToken, "files.info", { file: first });
      const file = record(info.file);
      if (file.id !== first) break;
      ts = shareTimestamp(file, c, threadTs);
      if (ts) return ts;
    } catch (error) {
      if (!(error instanceof SlackError) || error.response.status !== 404) break;
    }
  }
  throw new SlackError(0);
}
