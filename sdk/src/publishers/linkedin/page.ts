import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import axios from "axios";

import { PostError, PostErrorType } from "../../types";
import { getContentType, resolveMediaPath, TempFileManager } from "../../utils";
import { locateMentions } from "../../validation/attribution";

import type { PostResult } from "../../types";
import type { Content, Media, PostOptions } from "../../types/post";
import type { AxiosRequestConfig } from "axios";

const API = "https://api.linkedin.com/rest";
const VERSION = "202606";

// Posts API commentary uses LinkedIn's `little` markup. Treat user content as
// text so punctuation cannot become a malformed mention or truncate a post.
export function escapeLinkedInText(text: string): string {
  return text.replaceAll(/[|{}@[\]()<>#\\*_~]/g, String.raw`\$&`);
}

// A little hashtag template keeps punctuation escaping inside the value separate from the hashtag sign.
function formatLinkedInText(text: string): string {
  let formatted = "";
  let offset = 0;
  for (const match of text.matchAll(/(?<![\p{L}\p{M}\p{N}_#＃])([#＃])([\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*)/gu)) {
    formatted +=
      escapeLinkedInText(text.slice(offset, match.index)) +
      `{hashtag|${escapeLinkedInText(match[1])}|${escapeLinkedInText(match[2])}}`;
    offset = match.index + match[0].length;
  }
  return formatted + escapeLinkedInText(text.slice(offset));
}

export function formatLinkedInCommentary(
  text: string,
  mentions?: NonNullable<PostOptions["linkedin"]>["linkedinMentions"],
) {
  let commentary = "";
  let offset = 0;
  for (const range of locateMentions(text, mentions)) {
    commentary +=
      formatLinkedInText(text.slice(offset, range.start)) + `@[${escapeLinkedInText(range.name)}](${range.urn})`;
    offset = range.start + range.length;
  }
  return commentary + formatLinkedInText(text.slice(offset));
}

async function waitForMedia(kind: "images" | "videos", id: string, config: AxiosRequestConfig): Promise<void> {
  for (let attempt = 0; attempt < (kind === "videos" ? 65 : 23); attempt++) {
    const { data } = await axios.get(`${API}/${kind}/${encodeURIComponent(id)}`, config);
    if (data.status === "AVAILABLE") return;
    if (data.status === "PROCESSING_FAILED" || data.status === "FAILED") {
      throw new Error(`LinkedIn ${kind} processing failed. Check the media format and try again.`);
    }
    await delay(Math.min(2000 * (attempt + 1), 10_000));
  }
  throw new Error("LinkedIn media processing timed out. No post was created.");
}

function validateUploadUrl(value: string): void {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !(url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com") || url.hostname.endsWith(".licdn.com"))
  ) {
    throw new Error("LinkedIn returned an unsupported media upload URL");
  }
}

async function uploadPart(path: string, url: string, accessToken: string, firstByte: number, lastByte: number) {
  validateUploadUrl(url);
  const stream = fs.createReadStream(path, { start: firstByte, end: lastByte });
  try {
    return await axios.put(url, stream, {
      timeout: 600_000,
      maxRedirects: 0,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": getContentType(path),
        "Content-Length": lastByte - firstByte + 1,
      },
    });
  } finally {
    stream.destroy();
  }
}

async function uploadPageMedia(
  media: Media,
  path: string,
  author: string,
  accessToken: string,
  config: AxiosRequestConfig,
): Promise<string> {
  const size = fs.statSync(path).size;
  if (size === 0) throw new Error("Cannot upload empty LinkedIn media");
  if (media.type === "image") {
    const { data } = await axios.post(
      `${API}/images?action=initializeUpload`,
      { initializeUploadRequest: { owner: author } },
      config,
    );
    const { image, uploadUrl } = data.value ?? {};
    if (!image || !uploadUrl) throw new Error("LinkedIn did not return image upload information");
    await uploadPart(path, uploadUrl, accessToken, 0, size - 1);
    await waitForMedia("images", image, config);
    return image;
  }

  const { data } = await axios.post(
    `${API}/videos?action=initializeUpload`,
    {
      initializeUploadRequest: { owner: author, fileSizeBytes: size, uploadCaptions: false, uploadThumbnail: false },
    },
    config,
  );
  const { video, uploadToken, uploadInstructions } = (data.value ?? {}) as {
    video?: string;
    uploadToken?: string;
    uploadInstructions?: Array<{ uploadUrl: string; firstByte: number; lastByte: number }>;
  };
  if (!video || typeof uploadToken !== "string" || !uploadInstructions?.length)
    throw new Error("LinkedIn did not return video upload information");
  let expectedStart = 0;
  // Validate the complete byte range before uploading any part.
  for (const part of uploadInstructions) {
    if (
      !Number.isSafeInteger(part.firstByte) ||
      !Number.isSafeInteger(part.lastByte) ||
      part.firstByte !== expectedStart ||
      part.lastByte < part.firstByte ||
      part.lastByte >= size
    ) {
      throw new Error("LinkedIn returned invalid video upload ranges");
    }
    expectedStart = part.lastByte + 1;
  }
  if (expectedStart !== size) throw new Error("LinkedIn video upload ranges do not cover the entire file");
  const uploadedPartIds: string[] = [];
  for (const part of uploadInstructions) {
    const response = await uploadPart(path, part.uploadUrl, accessToken, part.firstByte, part.lastByte);
    const etag = response.headers.etag;
    if (typeof etag !== "string" || !etag) throw new Error("LinkedIn did not return a video upload ETag");
    uploadedPartIds.push(etag.replaceAll(/^"|"$/g, ""));
  }
  await axios.post(
    `${API}/videos?action=finalizeUpload`,
    { finalizeUploadRequest: { video, uploadToken, uploadedPartIds } },
    config,
  );
  await waitForMedia("videos", video, config);
  return video;
}

export async function publishLinkedInPage(
  accessToken: string,
  author: string,
  content: Content,
  options?: PostOptions["linkedin"],
): Promise<PostResult> {
  const config: AxiosRequestConfig = {
    timeout: 30_000,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Linkedin-Version": VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json",
    },
  };
  const temporary = new TempFileManager();
  let submitted = false;
  try {
    const uploaded: Array<{ id: string; altText?: string; title?: string }> = [];
    for (const media of content.media ?? []) {
      const { path, cleanup } = await resolveMediaPath(media);
      temporary.add(cleanup);
      const id = await uploadPageMedia(media, path, author, accessToken, config);
      uploaded.push({
        id,
        ...(media.type === "image" && media.caption ? { altText: media.caption } : {}),
        ...(media.type === "video" ? { title: media.title || "Video" } : {}),
      });
    }
    let postContent: Record<string, unknown> | undefined;
    if (uploaded.length > 1) postContent = { multiImage: { images: uploaded } };
    else if (uploaded.length === 1) postContent = { media: uploaded[0] };
    submitted = true;
    const response = await axios.post(
      `${API}/posts`,
      {
        author,
        commentary: formatLinkedInCommentary(content.text ?? "", options?.linkedinMentions),
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
        ...(postContent ? { content: postContent } : {}),
      },
      config,
    );
    const id = response.data?.id || response.headers?.["x-restli-id"];
    if (!id) throw new Error("LinkedIn did not return a post ID. Check the Page before retrying.");
    return {
      id,
      url: `https://www.linkedin.com/feed/update/${encodeURIComponent(id)}/`,
      error: PostErrorType.NO_ERROR,
    };
  } catch (error) {
    if (error instanceof PostError) throw error;
    const providerError = axios.isAxiosError(error);
    const status = providerError ? error.response?.status : undefined;
    const details = { stage: submitted ? "publish" : "prepare", ...(status && { httpStatus: status }) };
    if (status === 401 || status === 403) {
      throw new PostError(
        PostErrorType.CREDENTIALS_ERROR,
        "LinkedIn Page access expired or publishing permission was removed. Reconnect with a Page admin account.",
        details,
      );
    }
    if (status === 429)
      throw new PostError(PostErrorType.RATE_LIMIT_ERROR, "LinkedIn rate limit reached. Try again later.", details);
    if (submitted) {
      throw new PostError(
        PostErrorType.API_ERROR,
        "LinkedIn did not confirm the post. Check the Page before retrying.",
        details,
      );
    }
    const message = !providerError && error instanceof Error ? error.message : "LinkedIn media upload failed.";
    throw new PostError(PostErrorType.PREPARATION_ERROR, message, details);
  } finally {
    await temporary.cleanup();
  }
}
