import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import axios from "axios";
import sharp from "sharp";

import { isTransientDownloadError, remoteRequestConfig, validateUrlForSSRF } from "./media";
import { inspectVideo, type VideoInspection } from "./video-inspection";

import {
  ALLOWED_MEDIA_TYPES,
  detectMediaType,
  MAX_INSPECTABLE_IMAGE_BYTES,
  normalizeContentType,
} from "../media-types";
import {
  displayMessage,
  canonicalDisplayMessage,
  describeDisplayMessage,
  type DisplayMessage,
} from "../validation/display-message";

import type { Readable } from "node:stream";

// Bound network traffic and decoder work. Images are decoded; video prefixes
// identify candidates, then a full local-file probe measures the real streams.
const VIDEO_PREFIX_BYTES = 4096;
const MAX_INSPECTABLE_DOCUMENT_BYTES = 100 * 1024 * 1024;
const REMOTE_INSPECTION_TIMEOUT_MS = 30_000;
const REMOTE_INSPECTION_IDLE_TIMEOUT_MS = 25_000;
const REMOTE_INSPECTION_RETRY_DELAY_MS = 250;

interface RemoteMediaInspectionOptions {
  maxRedirects?: number;
  includeBytes?: boolean;
}

export interface MediaInspection {
  bytes?: Buffer;
  size: number;
  contentType: string;
  width?: number;
  height?: number;
  frames?: number;
  video?: VideoInspection;
}

export class MediaInspectionError extends Error {
  constructor(
    readonly code: string,
    message: string | DisplayMessage,
  ) {
    super(canonicalDisplayMessage(message));
    if (typeof message !== "string") describeDisplayMessage(this, message.source, message.values);
    this.name = "MediaInspectionError";
  }
}

const invalidMedia = () =>
  new MediaInspectionError(
    "media_invalid",
    displayMessage(
      "This URL or file does not contain a supported image or video. Upload the file directly; links to sign-in, preview, or download-confirmation pages cannot be published.",
    ),
  );

async function inspectStream(
  stream: Readable,
  size?: number,
  reportedType?: string,
  includeBytes = false,
): Promise<MediaInspection> {
  const chunks: Buffer[] = [];
  let length = 0;
  let contentType: string | undefined;
  try {
    if (reportedType && !ALLOWED_MEDIA_TYPES.has(reportedType) && reportedType !== "application/octet-stream") {
      throw invalidMedia();
    }
    for await (const value of stream) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      length += chunk.length;
      if (!contentType || contentType.startsWith("image/")) {
        chunks.push(chunk);
      }
      if (!contentType && length >= 12) {
        contentType = detectMediaType(Buffer.concat(chunks, length));
        if (!contentType) throw invalidMedia();
        if (reportedType && reportedType !== "application/octet-stream" && reportedType !== contentType) {
          throw new MediaInspectionError(
            "media_type_mismatch",
            displayMessage("The media bytes do not match its Content-Type. Upload the original file directly."),
          );
        }
        if (!contentType.startsWith("image/")) {
          chunks.length = 0;
        }
      }
      if (contentType === "application/pdf" && size !== undefined) {
        return { size, contentType };
      }
      if (contentType?.startsWith("video/") && length >= VIDEO_PREFIX_BYTES && size !== undefined) {
        return { size, contentType };
      }
      if (contentType === "application/pdf") {
        if (length > MAX_INSPECTABLE_DOCUMENT_BYTES) {
          return { size: length, contentType };
        }
        continue;
      }
      if (length > MAX_INSPECTABLE_IMAGE_BYTES) {
        throw new MediaInspectionError(
          "media_inspection_limit",
          displayMessage(
            "This media cannot be validated within the download limit. Use an image under 32 MB or a video URL that reports its file size.",
          ),
        );
      }
    }
    if (!contentType || length === 0) throw invalidMedia();
    if (size !== undefined && size !== length) {
      throw new MediaInspectionError(
        "media_incomplete",
        displayMessage(
          "The media download was incomplete. Upload the original file directly or use a reliable public URL.",
        ),
      );
    }
    if (!contentType.startsWith("image/")) return { size: length, contentType };
    const bytes = Buffer.concat(chunks, length);
    try {
      const decoder = sharp(bytes, { failOn: "warning", limitInputPixels: 40_000_000 });
      const metadata = await decoder.metadata();
      await decoder.stats();
      const rotated = metadata.orientation !== undefined && metadata.orientation >= 5;
      return {
        ...(includeBytes ? { bytes } : {}),
        size: length,
        contentType,
        width: rotated ? metadata.height : metadata.width,
        height: rotated ? metadata.width : metadata.height,
        frames: metadata.pages ?? 1,
      };
    } catch {
      throw new MediaInspectionError(
        "image_invalid",
        displayMessage(
          "The image is corrupt, incomplete, or too large to decode. Export it again as JPEG or PNG and upload the file directly.",
        ),
      );
    }
  } finally {
    stream.destroy();
  }
}

async function inspectRemoteResponse(url: string, options?: RemoteMediaInspectionOptions): Promise<MediaInspection> {
  // Retry the read once with a fresh deadline. Full video downloads and probes have their own limits.
  for (let retriesRemaining = 1; ; retriesRemaining--) {
    const signal = AbortSignal.timeout(REMOTE_INSPECTION_TIMEOUT_MS);
    try {
      const response = await axios.get<Readable>(url, {
        ...remoteRequestConfig(),
        ...(options?.maxRedirects !== undefined && { maxRedirects: options.maxRedirects }),
        timeout: REMOTE_INSPECTION_IDLE_TIMEOUT_MS,
        signal,
        responseType: "stream",
        headers: { "Accept-Encoding": "identity" },
      });
      const rawSize = response.headers["content-length"];
      const size = rawSize === undefined ? undefined : Number(rawSize);
      return await inspectStream(
        response.data,
        Number.isSafeInteger(size) && size! >= 0 ? size : undefined,
        normalizeContentType(String(response.headers["content-type"] ?? ""), ""),
        options?.includeBytes,
      );
    } catch (error) {
      // Axios can reject on HTTP status while the response body is still open.
      if (axios.isAxiosError<Readable>(error)) error.response?.data?.destroy?.();
      const retryable =
        error instanceof MediaInspectionError
          ? error.code === "media_incomplete"
          : signal.aborted || isTransientDownloadError(error);
      if (retriesRemaining === 0 || !retryable) throw error;
      await delay(REMOTE_INSPECTION_RETRY_DELAY_MS);
    }
  }
}

/** Inspect without cookies/authentication, exactly as a publishing provider must. */
export async function inspectRemoteMedia(
  url: string,
  options?: RemoteMediaInspectionOptions,
): Promise<MediaInspection> {
  validateUrlForSSRF(url);
  try {
    const inspection = await inspectRemoteResponse(url, options);
    if (inspection.contentType.startsWith("video/")) {
      inspection.video = await inspectVideo({ url });
      if (inspection.video.size > 0) inspection.size = inspection.video.size;
      if (inspection.video.container?.includes("matroska")) inspection.contentType = "video/webm";
      else if (inspection.video.container?.includes("mov") && inspection.contentType !== "video/quicktime")
        inspection.contentType = "video/mp4";
      inspection.width = inspection.video.width;
      inspection.height = inspection.video.height;
    }
    return inspection;
  } catch (error) {
    if (error instanceof MediaInspectionError) throw error;
    throw new MediaInspectionError(
      "media_unavailable",
      displayMessage(
        "SimplePost couldn't fully inspect this media. Use a public URL, a valid image or video, and a remote video under the 500 MB inspection/download limit.",
      ),
    );
  }
}

export async function inspectLocalMedia(filePath: string): Promise<MediaInspection> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw invalidMedia();
    const inspection = await inspectStream(createReadStream(filePath), info.size);
    if (inspection.contentType.startsWith("video/")) {
      inspection.video = await inspectVideo({ path: filePath });
      if (inspection.video.size > 0) inspection.size = inspection.video.size;
      if (inspection.video.container?.includes("matroska")) inspection.contentType = "video/webm";
      else if (inspection.video.container?.includes("mov") && inspection.contentType !== "video/quicktime")
        inspection.contentType = "video/mp4";
      inspection.width = inspection.video.width;
      inspection.height = inspection.video.height;
    }
    return inspection;
  } catch (error) {
    if (error instanceof MediaInspectionError) throw error;
    throw new MediaInspectionError(
      "media_unavailable",
      displayMessage(
        "SimplePost couldn't fully inspect this media file. Check its path, permissions and encoding; install a supported ffprobe binary.",
      ),
    );
  }
}
