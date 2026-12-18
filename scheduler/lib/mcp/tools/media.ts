import { createReadStream } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { finished } from "node:stream/promises";

import { downloadToTempFile, generateFileKey, S3MediaUploader } from "@simple-post/sdk";
import {
  ALLOWED_MEDIA_TYPES,
  detectMediaType,
  MAX_INSPECTABLE_IMAGE_BYTES,
  normalizeContentType,
} from "@simple-post/sdk/media-types";
import { z } from "zod";

import { requireBigBang } from "@/lib/features";
import { serverMessage, type AuthoredMessage } from "@/lib/i18n/server";
import { mediaLogger, serializeError } from "@/lib/logger";
import { McpToolError, mediaSourceExpiredError } from "@/lib/mcp/tool-errors";
import { API_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import { ApiError } from "@/lib/utils/errors";

const MAX_FILE_SIZE = API_UPLOAD_MAX_BYTES;
const STORAGE_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

const MIME_EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "application/pdf": "pdf",
};

const log = mediaLogger.child({ tool: "mcp.upload_media" });

export const UPLOAD_MEDIA_DESCRIPTION =
  "Import an image or video into SimplePost storage from either an external URL or a registered file parameter supplied by the current chat client. Pass exactly one of url or file. Never construct, copy, or reuse a file reference. A file call can fail either with MEDIA_FILE_REFERENCE_UNAVAILABLE from SimplePost or with UNREGISTERED_FILE_REFERENCE raised by the chat client itself; both mean the same thing. On either one, if the same media has a public URL, retry once with url and omit file; otherwise ask the user to reattach it and do not retry the same reference. Returns a public media URL and metadata for posting tools.";

export function getUploadMediaDescription(includeDocuments = false): string {
  if (!includeDocuments) return UPLOAD_MEDIA_DESCRIPTION;
  return `${UPLOAD_MEDIA_DESCRIPTION} Also supports PDF files (application/pdf) for LinkedIn PDF carousels.`;
}

const fileParamSchema = z
  .object({
    download_url: z.string().url().describe("Temporary file download URL provided by the chat client."),
    file_id: z.string().min(1).describe("File id assigned by the chat client."),
    file_name: z.string().min(1).optional().describe("Original filename when provided by the chat client."),
    name: z.string().min(1).optional().describe("Original filename when provided by the host."),
    mime_type: z.string().min(1).optional().describe("MIME type when provided by the chat client."),
    mimeType: z.string().min(1).optional().describe("MIME type when provided by the host."),
    size: z.number().optional().describe("File size in bytes when provided by the host."),
  })
  .passthrough();

export function createUploadMediaSchema(includeDocuments = false) {
  return z.object({
    file: fileParamSchema
      .optional()
      .describe(
        includeDocuments
          ? "Registered image, video, or PDF file parameter supplied directly by the current chat client. Pass it unchanged; never construct it from a file id, filename, path, or earlier message. Provide either file or url. Supported: JPEG, PNG, GIF, WebP, MP4, QuickTime, WebM, PDF (LinkedIn carousels). Do not pass base64 bytes."
          : "Registered image or video file parameter supplied directly by the current chat client. Pass it unchanged; never construct it from a file id, filename, path, or earlier message. Provide either file or url. Supported: JPEG, PNG, GIF, WebP, MP4, QuickTime, WebM. Do not pass base64 bytes.",
      ),
    url: z
      .string()
      .url()
      .optional()
      .describe("External media URL to import into SimplePost storage. Provide either url or file."),
    filename: z
      .string()
      .min(1)
      .optional()
      .describe(
        includeDocuments
          ? "Optional filename override including extension, e.g. 'photo.jpg', 'clip.mp4', or 'deck.pdf'."
          : "Optional filename override including extension, e.g. 'photo.jpg' or 'clip.mp4'.",
      ),
    mimeType: z
      .string()
      .min(1)
      .optional()
      .describe(
        includeDocuments
          ? "Optional MIME type override. Supported: image/jpeg, image/png, image/gif, image/webp, video/mp4, video/quicktime, video/webm, application/pdf."
          : "Optional MIME type override. Supported: image/jpeg, image/png, image/gif, image/webp, video/mp4, video/quicktime, video/webm.",
      ),
  });
}

export const uploadMediaSchema = createUploadMediaSchema(false);

export type UploadMediaInput = z.infer<typeof uploadMediaSchema>;

export function createUploadMediaOutputSchema(includeDocuments = false) {
  return z.object({
    kind: z.literal("media_upload"),
    type: includeDocuments ? z.enum(["image", "video", "document"]) : z.enum(["image", "video"]),
    url: z.string().url(),
    filename: z.string(),
    size: z.number(),
    mimeType: z.string(),
  });
}

export const uploadMediaOutputSchema = createUploadMediaOutputSchema(false);

interface ResolvedUploadSource {
  filename: string;
  mimeType: string;
  size: number;
  tempPath: string;
}

interface MediaSample {
  header: Buffer;
  size: number;
  tail: Buffer;
}

const MIME_LABEL: Record<string, string> = {
  "image/jpeg": "JPEG image",
  "image/png": "PNG image",
  "image/gif": "GIF image",
  "image/webp": "WebP image",
  "video/mp4": "MP4 video",
  "video/quicktime": "QuickTime video",
  "video/webm": "WebM video",
  "application/pdf": "PDF document",
};

function mimeLabel(mimeType: string): string {
  return MIME_LABEL[mimeType] ?? mimeType;
}

const FILE_TOO_LARGE_MESSAGE = serverMessage("This file is too large — the maximum size is {{size, number}} MiB.", {
  size: MAX_FILE_SIZE / (1024 * 1024),
});
const IMAGE_TOO_LARGE_MESSAGE = serverMessage(
  "This image is larger than {{imageSize, number}} MiB, which is the most SimplePost can inspect and fit. Resize or re-export it before uploading. Videos may still be up to {{videoSize, number}} MiB.",
  { imageSize: MAX_INSPECTABLE_IMAGE_BYTES / (1024 * 1024), videoSize: MAX_FILE_SIZE / (1024 * 1024) },
);

function mediaError(
  code: string,
  message: string | AuthoredMessage,
  stage: ConstructorParameters<typeof McpToolError>[0]["stage"],
  recovery: ConstructorParameters<typeof McpToolError>[0]["recovery"],
  maxAutomaticRetries = 0,
  statusCode = 400,
  cause?: unknown,
): McpToolError {
  const error = new McpToolError({ code, message, stage, recovery, maxAutomaticRetries, statusCode });
  if (cause !== undefined) error.cause = cause;
  return error;
}

function tooLargeError(): McpToolError {
  return mediaError("MEDIA_TOO_LARGE", FILE_TOO_LARGE_MESSAGE, "media_validation", "replace_media");
}

function imageTooLargeError(): McpToolError {
  return mediaError("MEDIA_IMAGE_TOO_LARGE", IMAGE_TOO_LARGE_MESSAGE, "media_validation", "replace_media");
}

function corruptedFileError(mimeType: string): McpToolError {
  return mediaError(
    "MEDIA_CORRUPT",
    serverMessage(
      "This {{format}} appears to be corrupted or incomplete. Please re-upload it or try a different file.",
      { format: serverMessage(mimeLabel(mimeType)) },
    ),
    "media_validation",
    "replace_media",
  );
}

function extensionForMimeType(mimeType: string): string {
  return MIME_EXTENSION[mimeType] ?? "bin";
}

function filenameFromUrl(url: string): string | undefined {
  try {
    const pathname = new URL(url).pathname;
    const name = pathname.split("/").findLast(Boolean);
    return name ? decodeURIComponent(name) : undefined;
  } catch {
    return undefined;
  }
}

function ensureFilenameExtension(filename: string, mimeType: string): string {
  const desired = extensionForMimeType(mimeType);
  const withoutQuery = filename.split(/[?#]/)[0] || "media";
  const current = withoutQuery.split(".").pop()?.toLowerCase();
  const validForType =
    (mimeType === "image/jpeg" && (current === "jpg" || current === "jpeg")) ||
    (mimeType === "video/mp4" && (current === "mp4" || current === "m4v")) ||
    current === desired;

  if (validForType) return withoutQuery;

  const stem = withoutQuery.includes(".") ? withoutQuery.slice(0, withoutQuery.lastIndexOf(".")) : withoutQuery;
  return `${stem || "media"}.${desired}`;
}

function hasJpegEndMarker(buffer: Buffer): boolean {
  for (let i = buffer.length - 2; i >= Math.max(0, buffer.length - 4096); i -= 1) {
    if (buffer[i] === 255 && buffer[i + 1] === 217) return true;
  }
  return false;
}

function hasPngEndChunk(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  for (let i = buffer.length - 12; i >= Math.max(0, buffer.length - 4096); i -= 1) {
    if (
      buffer[i] === 0 &&
      buffer[i + 1] === 0 &&
      buffer[i + 2] === 0 &&
      buffer[i + 3] === 0 &&
      buffer.subarray(i + 4, i + 8).toString("ascii") === "IEND"
    ) {
      return true;
    }
  }
  return false;
}

function assertCompleteMedia({ header, size, tail }: MediaSample, mimeType: string): void {
  if (size > MAX_FILE_SIZE) {
    throw tooLargeError();
  }

  // An image above the inspection ceiling would upload here and then fail every
  // later validation with no way for the user to recover, so refuse it now.
  if (mimeType.startsWith("image/") && size > MAX_INSPECTABLE_IMAGE_BYTES) {
    throw imageTooLargeError();
  }

  // The stored type has to be the one the bytes declare. Validation re-detects
  // from bytes; if the two ever disagree the object is permanently unpublishable.
  if (detectMediaType(header) !== mimeType) {
    throw mediaError(
      "MEDIA_TYPE_MISMATCH",
      serverMessage("This file doesn't appear to be a valid {{value1}}. Please re-upload it or try a different file.", {
        value1: String(mimeLabel(mimeType)),
      }),
      "media_validation",
      "replace_media",
    );
  }

  if (mimeType === "image/jpeg" && !hasJpegEndMarker(tail)) {
    throw corruptedFileError(mimeType);
  }
  if (mimeType === "image/png" && !hasPngEndChunk(tail)) {
    throw corruptedFileError(mimeType);
  }
  if (mimeType === "image/gif" && tail.at(-1) !== 59) {
    throw corruptedFileError(mimeType);
  }
  if (mimeType === "image/webp") {
    const expectedLength = header.readUInt32LE(4) + 8;
    if (expectedLength > size) {
      throw corruptedFileError(mimeType);
    }
  }
}

function resolveMimeType(sample: MediaSample, declaredMimeType: string | undefined, filename: string): string {
  const normalized = normalizeContentType(declaredMimeType ?? "", filename);
  // The bytes decide, for video as much as for images: a filename extension or
  // a client-declared type is only a hint, and plenty of real media arrives at
  // URLs with no extension at all. The declared type is the fallback for the
  // rare container these signatures cannot name.
  const resolvedType = detectMediaType(sample.header) ?? normalized;

  if (!resolvedType || !ALLOWED_MEDIA_TYPES.has(resolvedType)) {
    const publicFormats = [...ALLOWED_MEDIA_TYPES].filter((type) => type !== "application/pdf").join(", ");
    const textPrefix = sample.header.subarray(0, 256).toString("utf8").trimStart().toLowerCase();
    const appearsToBeHtml = textPrefix.startsWith("<!doctype html") || textPrefix.startsWith("<html");
    throw mediaError(
      appearsToBeHtml ? "MEDIA_SOURCE_NOT_MEDIA" : "MEDIA_UNSUPPORTED_TYPE",
      appearsToBeHtml
        ? serverMessage(
            "The media URL returned an HTML page instead of an image or video. Provide a direct, publicly downloadable media URL.",
          )
        : declaredMimeType
          ? serverMessage("This file type ({{type}}) isn't supported. Supported formats: {{formats}}.", {
              type: declaredMimeType,
              formats: publicFormats,
            })
          : serverMessage("This file type isn't supported. Supported formats: {{formats}}.", {
              formats: publicFormats,
            }),
      "media_validation",
      "replace_media",
    );
  }

  assertCompleteMedia(sample, resolvedType);
  return resolvedType;
}

async function readMediaSample(tempPath: string): Promise<MediaSample> {
  const file = await open(tempPath, "r");
  try {
    const { size } = await file.stat();
    if (size === 0) {
      throw mediaError(
        "MEDIA_EMPTY",
        serverMessage("The downloaded file is empty. Please re-attach the file and try again."),
        "media_validation",
        "reattach",
      );
    }
    if (size > MAX_FILE_SIZE) {
      throw tooLargeError();
    }

    const header = Buffer.alloc(Math.min(size, 32));
    const tail = Buffer.alloc(Math.min(size, 4096));
    await file.read(header, 0, header.length, 0);
    await file.read(tail, 0, tail.length, Math.max(0, size - tail.length));
    return { header, size, tail };
  } finally {
    await file.close();
  }
}

export async function resolveUploadSource(input: UploadMediaInput, maxBytes?: number): Promise<ResolvedUploadSource> {
  if (Boolean(input.file) === Boolean(input.url)) {
    throw mediaError(
      "MEDIA_SOURCE_REQUIRED",
      serverMessage("Provide exactly one media source: file or url."),
      "tool_input",
      "stop",
    );
  }

  const inputFileSize = input.file?.size ?? 0;

  if (inputFileSize > 0 && inputFileSize > (maxBytes ?? MAX_FILE_SIZE)) {
    throw tooLargeError();
  }

  // Use the SDK's bounded, DNS-pinned downloader so a crafted file parameter
  // cannot reach loopback, private networks, cloud metadata, or an unsafe
  // redirect target.
  const sourceUrl = input.file?.download_url ?? input.url!;
  let tempPath: string;
  try {
    tempPath =
      maxBytes === undefined
        ? await downloadToTempFile(sourceUrl)
        : await downloadToTempFile(sourceUrl, undefined, maxBytes);
  } catch (error) {
    const candidate = error as { code?: unknown; message?: unknown; response?: { status?: unknown } };
    const status = typeof candidate.response?.status === "number" ? candidate.response.status : undefined;
    const errorCode = typeof candidate.code === "string" ? candidate.code : "";
    const errorMessage = typeof candidate.message === "string" ? candidate.message : "";
    if (status === 413 || /exceeds the maximum download size/i.test(errorMessage)) throw tooLargeError();
    if (input.file) {
      throw mediaError(
        "MEDIA_FILE_REFERENCE_UNAVAILABLE",
        serverMessage(
          "The attached file could not be downloaded. If the same media has a public URL, retry upload_media once with url and omit file. Otherwise ask the user to reattach the file in their current message; do not retry the same file reference.",
        ),
        "source_download",
        "retry_with_url_or_reattach",
        1,
        400,
        error,
      );
    }
    if (status === 401 || status === 403) {
      throw mediaError(
        "MEDIA_SOURCE_AUTH_REQUIRED",
        serverMessage("The media URL requires authentication. Provide a direct, publicly downloadable media URL."),
        "source_download",
        "replace_media",
        0,
        400,
        error,
      );
    }
    if (status === 404 || status === 410) throw mediaSourceExpiredError(error);
    const transient =
      status === 408 ||
      status === 429 ||
      (status !== undefined && status >= 500) ||
      ["ECONNABORTED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT"].includes(errorCode);
    throw mediaError(
      "MEDIA_SOURCE_UNAVAILABLE",
      transient
        ? serverMessage(
            "The media URL could not be downloaded because of a temporary network or origin failure. Retry once.",
          )
        : serverMessage("The media URL could not be downloaded. Provide a direct, publicly downloadable media URL."),
      "source_download",
      transient ? "retry_same" : "replace_media",
      transient ? 1 : 0,
      transient ? 503 : 400,
      error,
    );
  }
  try {
    const sample = await readMediaSample(tempPath);

    const declaredType = input.mimeType ?? input.file?.mime_type ?? input.file?.mimeType;
    const filename =
      input.filename ??
      input.file?.file_name ??
      input.file?.name ??
      filenameFromUrl(sourceUrl) ??
      `${input.file?.file_id ?? "media"}.${extensionForMimeType(declaredType ?? "application/octet-stream")}`;
    const mimeType = resolveMimeType(sample, declaredType, filename);

    return {
      filename: ensureFilenameExtension(filename, mimeType),
      mimeType,
      size: sample.size,
      tempPath,
    };
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

export async function uploadMedia(userId: string, input: UploadMediaInput) {
  const startedAt = Date.now();
  const sourceType = input.url ? "external_url" : "file_param";
  let source: ResolvedUploadSource | undefined;

  try {
    log.info(
      { sourceType, hasFilename: Boolean(input.filename), hasMimeType: Boolean(input.mimeType) },
      "Starting MCP media upload",
    );

    source = await resolveUploadSource(input);
    if (source.mimeType === "application/pdf") {
      await requireBigBang(userId);
    }
    log.info(
      {
        sourceType,
        filename: source.filename,
        mimeType: source.mimeType,
        size: source.size,
        elapsedMs: Date.now() - startedAt,
      },
      "Resolved MCP media upload source",
    );

    const key = generateFileKey(userId, source.filename);
    const uploadStartedAt = Date.now();
    // Construct the uploader first: if storage is unconfigured it throws here,
    // and an already-open read stream would leak because the try/finally that
    // destroys it has not started yet.
    const uploader = new S3MediaUploader();
    const uploadStream = createReadStream(source.tempPath);
    // Once the upload fails nothing consumes this stream, and the outer finally
    // unlinks the file — possibly while its fs.open is still in flight. With no
    // listener that late ENOENT becomes an unhandled error event and takes the
    // process down. A genuine read error still reaches the uploader, which owns
    // reporting it.
    uploadStream.on("error", () => {});
    let url: string;
    try {
      try {
        url = await uploader.uploadStream(uploadStream, key, source.mimeType, {
          timeoutMs: STORAGE_UPLOAD_TIMEOUT_MS,
        });
      } catch (error) {
        throw mediaError(
          "MEDIA_STORAGE_FAILED",
          serverMessage(
            "SimplePost could not store the validated media because of a temporary storage failure. Retry once.",
          ),
          "storage_upload",
          "retry_same",
          1,
          503,
          error,
        );
      }
    } finally {
      uploadStream.destroy();
      await finished(uploadStream).catch(() => {});
    }
    log.info(
      {
        sourceType,
        filename: source.filename,
        mimeType: source.mimeType,
        size: source.size,
        storageElapsedMs: Date.now() - uploadStartedAt,
        totalElapsedMs: Date.now() - startedAt,
      },
      "Completed MCP media upload",
    );

    let mediaType: "image" | "video" | "document" = "image";
    if (source.mimeType.startsWith("video/")) {
      mediaType = "video";
    } else if (source.mimeType === "application/pdf") {
      mediaType = "document";
    }

    return {
      kind: "media_upload" as const,
      type: mediaType,
      url,
      filename: source.filename,
      size: source.size,
      mimeType: source.mimeType,
    };
  } catch (error) {
    const isClientError = error instanceof ApiError && error.statusCode < 500;
    log[isClientError ? "warn" : "error"](
      {
        sourceType,
        elapsedMs: Date.now() - startedAt,
        err: serializeError(error),
      },
      isClientError ? "MCP media upload rejected" : "Failed MCP media upload",
    );
    throw error;
  } finally {
    if (source) {
      await unlink(source.tempPath).catch(() => {});
    }
  }
}
