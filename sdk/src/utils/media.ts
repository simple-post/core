import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import axios, { type AxiosRequestConfig } from "axios";
import { v7 as uuidv7 } from "uuid";

import type { Media, Video } from "../types/post";
import type { Readable } from "node:stream";

/**
 * Checks if a media source is a URL
 */
export const isUrl = (source: string): boolean => {
  try {
    const url = new URL(source);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * Gets the media source (path or url) from a media object
 */
export const getMediaSource = (media: Media): string | undefined => {
  return media.path || media.url;
};

/**
 * Checks if media has a valid source (either path or url)
 */
export const hasValidSource = (media: Media): boolean => {
  return Boolean(media.path || media.url);
};

/**
 * Gets the file extension from a URL or path
 */
const getExtensionFromSource = (source: string): string => {
  try {
    const url = new URL(source);
    const pathname = url.pathname;
    const ext = path.extname(pathname);
    return ext || "";
  } catch {
    return path.extname(source);
  }
};

/**
 * Safely removes a temp file, ignoring errors
 */
const cleanupTempFile = (filePath: string): void => {
  try {
    if (fs.existsSync(/* turbopackIgnore: true */ filePath)) {
      fs.unlinkSync(/* turbopackIgnore: true */ filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
};

/**
 * Checks if a hostname is localhost
 */
const isLocalhost = (hostname: string): boolean => {
  const lowercaseHostname = hostname.toLowerCase();
  return (
    lowercaseHostname === "localhost" ||
    lowercaseHostname === "127.0.0.1" ||
    lowercaseHostname === "::1" ||
    lowercaseHostname === "[::1]" ||
    lowercaseHostname === "0.0.0.0"
  );
};

/**
 * Checks if a parsed IPv4 address (as four octets) is in a private/internal
 * range. Operating on numbers instead of the string representation closes
 * the decimal/octal/hex literal bypasses (e.g. http://2130706433/).
 */
const isPrivateIPv4 = (octets: number[]): boolean => {
  const [a, b] = octets;

  if (a === 127) return true; // Loopback (127.0.0.0/8)
  if (a === 10) return true; // Private Class A (10.0.0.0/8)
  if (a === 172 && b >= 16 && b <= 31) return true; // Private Class B (172.16.0.0/12)
  if (a === 192 && b === 168) return true; // Private Class C (192.168.0.0/16)
  if (a === 169 && b === 254) return true; // Link-local incl. cloud metadata (169.254.0.0/16)
  if (a === 0) return true; // Current network (0.0.0.0/8)
  if (a === 100 && b >= 64 && b <= 127) return true; // Shared address space (100.64.0.0/10)
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast (224.0.0.0/4), reserved (240.0.0.0/4), broadcast

  return false;
};

/**
 * Checks if an IP address literal is in a private/internal range.
 * Blocks: private networks, loopback, link-local, cloud metadata, etc.
 */
const isPrivateIP = (ip: string): boolean => {
  // Remove IPv6 brackets if present
  const cleanIP = ip.replace(/^\[/, "").replace(/\]$/, "");

  if (net.isIPv4(cleanIP)) {
    return isPrivateIPv4(cleanIP.split(".").map(Number));
  }

  if (net.isIPv6(cleanIP)) {
    const lower = cleanIP.toLowerCase();

    // IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:hex) — validate the
    // embedded IPv4 address numerically.
    const mapped = /^::ffff:(.+)$/.exec(lower);
    if (mapped) {
      const tail = mapped[1];
      if (net.isIPv4(tail)) {
        return isPrivateIPv4(tail.split(".").map(Number));
      }
      // Hex-grouped form (::ffff:7f00:1)
      const groups = tail.split(":");
      if (groups.length === 2) {
        const value = (Number.parseInt(groups[0], 16) << 16) | Number.parseInt(groups[1], 16);
        return isPrivateIPv4([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
      }
    }

    const ipv6Patterns = [
      /^::1$/, // Loopback
      /^::$/, // Unspecified
      /^fe[89ab][0-9a-f]:/, // Link-local (fe80::/10)
      /^f[cd][0-9a-f]{2}:/, // Unique local (fc00::/7)
      /^ff[0-9a-f]{2}:/, // Multicast
    ];

    return ipv6Patterns.some((pattern) => pattern.test(lower));
  }

  return false;
};

// Hostnames pointing at cloud metadata / internal services.
// AWS, GCP, Azure, and other cloud providers use 169.254.169.254; some also
// use hostnames like metadata.google.internal.
const blockedHostPatterns = [/^metadata\./i, /\.internal$/i, /^internal\./i];

/**
 * Validates a URL string to prevent SSRF attacks. This is the synchronous
 * first line of defense (protocol, IP literals, blocked hostnames); names
 * that resolve to private addresses are caught at connection time by
 * ssrfSafeLookup below.
 */
export const validateUrlForSSRF = (urlString: string): void => {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlString);
  } catch {
    throw new Error(`Invalid URL: ${urlString}`);
  }

  // Only allow http and https protocols
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Invalid URL protocol: ${parsedUrl.protocol}. Only http and https are allowed.`);
  }

  const hostname = parsedUrl.hostname;

  // Block localhost
  if (isLocalhost(hostname)) {
    throw new Error(`Access to localhost URLs is not allowed: ${urlString}`);
  }

  // Block private/internal IP address literals
  if (isPrivateIP(hostname)) {
    throw new Error(`Access to private/internal IP addresses is not allowed: ${urlString}`);
  }

  for (const pattern of blockedHostPatterns) {
    if (pattern.test(hostname)) {
      throw new Error(`Access to internal/metadata endpoints is not allowed: ${urlString}`);
    }
  }
};

type SsrfSafeLookup = NonNullable<AxiosRequestConfig["lookup"]>;

/**
 * DNS lookup wrapper that rejects hostnames resolving to private/internal
 * addresses. Used as the `lookup` for outbound media requests so the check
 * applies to the address actually connected to — closing the
 * public-DNS-name-resolving-to-internal-IP bypass (and DNS rebinding, since
 * validation happens on the same resolution used for the connection).
 */
const ssrfSafeLookup: SsrfSafeLookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
      return;
    }

    const resolved = Array.isArray(addresses) ? addresses : [addresses];
    const blocked = resolved.find((address) => isLocalhost(address.address) || isPrivateIP(address.address));
    if (blocked) {
      callback(
        new Error(`Access to private/internal IP addresses is not allowed: ${hostname} -> ${blocked.address}`),
        [],
      );
      return;
    }

    callback(null, resolved as Parameters<typeof callback>[1]);
  });
};

export const remoteRequestConfig = (): AxiosRequestConfig => ({
  timeout: 15_000,
  maxRedirects: 5,
  lookup: ssrfSafeLookup,
  beforeRedirect: (options: Record<string, unknown>) => {
    const redirectUrl =
      typeof options.href === "string"
        ? options.href
        : `${String(options.protocol)}//${String(options.hostname)}${String(options.path ?? "")}`;
    validateUrlForSSRF(redirectUrl);
  },
});

const parseByteCount = (value: unknown): number | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;

  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

const parseContentRangeSize = (value: unknown): number | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;

  const match = /\/(\d+)$/.exec(raw.trim());
  return match ? parseByteCount(match[1]) : undefined;
};

/**
 * Determines a remote media file's actual byte size without downloading the
 * full payload. Caller-provided size metadata is intentionally not trusted:
 * external clients may omit it, send 0, or retain a stale value.
 *
 * A HEAD request is preferred. Servers that do not expose Content-Length on
 * HEAD are retried with a one-byte range request and the total is read from
 * Content-Range. All requests use the same SSRF and redirect protections as
 * full media downloads.
 */
export const getRemoteMediaSize = async (url: string): Promise<number> => {
  validateUrlForSSRF(url);

  try {
    const response = await axios.head(url, {
      ...remoteRequestConfig(),
      headers: { "Accept-Encoding": "identity" },
    });
    const size = parseByteCount(response.headers["content-length"]);
    if (size !== undefined) return size;
  } catch {
    // Some media origins reject HEAD. Fall back to a one-byte GET below.
  }

  let stream: Readable | undefined;
  try {
    const response = await axios.get<Readable>(url, {
      ...remoteRequestConfig(),
      responseType: "stream",
      headers: {
        "Accept-Encoding": "identity",
        Range: "bytes=0-0",
      },
      validateStatus: (status) => (status >= 200 && status < 300) || status === 416,
    });
    stream = response.data;

    const contentRangeSize = parseContentRangeSize(response.headers["content-range"]);
    if (contentRangeSize !== undefined) return contentRangeSize;

    // A server may ignore Range and return 200. In that case Content-Length
    // describes the complete identity-encoded response.
    if (response.status === 200) {
      const contentLength = parseByteCount(response.headers["content-length"]);
      if (contentLength !== undefined) return contentLength;
    }
  } finally {
    stream?.destroy();
  }

  throw new Error(`The remote server did not provide a reliable file size for ${url}`);
};

// Maximum size of a downloaded media file. Matches the 500 MB upload limit
// enforced by the HTTP server and scheduler upload endpoints.
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;

// Remote media downloads are safe to retry because they are read-only. Keep
// the budget small so a brief CDN/origin connection reset does not fail an
// otherwise valid post without turning a persistent outage into a long stall.
const DOWNLOAD_RETRY_DELAYS_MS = [250, 750] as const;
const TRANSIENT_DOWNLOAD_ERROR_CODES = new Set([
  "EAI_AGAIN",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ERR_STREAM_PREMATURE_CLOSE",
  "ETIMEDOUT",
]);

export const isTransientDownloadError = (error: unknown): boolean => {
  const candidate = error as {
    code?: unknown;
    cause?: { code?: unknown };
    response?: { status?: unknown };
  };
  const status = typeof candidate?.response?.status === "number" ? candidate.response.status : undefined;
  if (status === 408 || status === 425 || status === 429 || (status !== undefined && status >= 500)) return true;

  const code = typeof candidate?.code === "string" ? candidate.code : candidate?.cause?.code;
  return typeof code === "string" && TRANSIENT_DOWNLOAD_ERROR_CODES.has(code);
};

const waitForDownloadRetry = (delayMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, delayMs));

/**
 * Downloads a file from a URL to a temporary local file
 * Returns the path to the downloaded file
 */
export const downloadToTempFile = async (
  url: string,
  preferredExtension?: string,
  maxBytes = MAX_DOWNLOAD_BYTES,
): Promise<string> => {
  // Validate URL to prevent SSRF attacks
  validateUrlForSSRF(url);

  // Determine file extension early from URL
  const extension = preferredExtension || getExtensionFromSource(url);

  // Create temp file path before making the request
  const tempDir = os.tmpdir();
  const tempFilename = `simplepost_${uuidv7()}${extension || ".tmp"}`;
  // The path is runtime-only and must not be interpreted as a build-time file
  // dependency by Next.js/Turbopack's NFT tracing.
  let tempFilePath = path.join(/* turbopackIgnore: true */ tempDir, tempFilename);

  for (let attempt = 0; attempt <= DOWNLOAD_RETRY_DELAYS_MS.length; attempt++) {
    let responseStream: Readable | undefined;
    try {
      const response = await axios.get<Readable>(url, {
        responseType: "stream",
        timeout: 120_000, // 2 minutes timeout for large files
        maxContentLength: maxBytes,
        maxBodyLength: Infinity,
        maxRedirects: 5,
        // Validate the address actually connected to, not just the URL string.
        lookup: ssrfSafeLookup,
        // Each redirect hop is re-validated: a public URL must not be able to
        // bounce the request to localhost, a private address, or a metadata
        // endpoint. IP-literal hops would bypass DNS lookup entirely, so the
        // string-level check here is load-bearing.
        beforeRedirect: (options: Record<string, unknown>) => {
          const redirectUrl =
            typeof options.href === "string"
              ? options.href
              : `${String(options.protocol)}//${String(options.hostname)}${String(options.path ?? "")}`;
          validateUrlForSSRF(redirectUrl);
        },
      });
      responseStream = response.data;

      const contentLength = Number(response.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        response.data.destroy();
        throw new Error(`Media at ${url} exceeds the maximum download size of ${maxBytes} bytes`);
      }

      // Try to get extension from content-type if not available
      if (!extension) {
        const contentType = response.headers["content-type"] as string;
        if (contentType) {
          const mimeToExt: Record<string, string> = {
            "video/mp4": ".mp4",
            "video/quicktime": ".mov",
            "video/webm": ".webm",
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/gif": ".gif",
            "image/webp": ".webp",
            "application/pdf": ".pdf",
          };
          const detectedExt = mimeToExt[contentType.split(";")[0]];
          if (detectedExt) {
            // Update the temp file path with the correct extension
            const newTempFilePath = tempFilePath.replace(/\.tmp$/, detectedExt);
            if (newTempFilePath !== tempFilePath) {
              tempFilePath = newTempFilePath;
            }
          }
        }
      }

      // Write the stream to temp file, enforcing the size cap while streaming
      // (the content-length header is optional and can lie).
      const writer = fs.createWriteStream(/* turbopackIgnore: true */ tempFilePath);
      let receivedBytes = 0;
      const sizeLimiter = new Transform({
        transform(chunk: Buffer, _encoding, transformCallback) {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            transformCallback(new Error(`Media at ${url} exceeds the maximum download size of ${maxBytes} bytes`));
            return;
          }
          transformCallback(null, chunk);
        },
      });

      await pipeline(response.data, sizeLimiter, writer);
      return tempFilePath;
    } catch (error) {
      responseStream?.destroy?.();
      cleanupTempFile(tempFilePath);

      const retryDelayMs = DOWNLOAD_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs === undefined || !isTransientDownloadError(error)) throw error;
      await waitForDownloadRetry(retryDelayMs);
    }
  }

  throw new Error("Media download retry loop exited unexpectedly");
};

/**
 * Resolves a media item to a local file path.
 * If the media has a path, returns it directly.
 * If the media has a url, downloads it to a temp file and returns the path.
 * Returns the path and a cleanup function to delete the temp file if one was created.
 */
export const resolveMediaPath = async (
  media: Media,
): Promise<{ path: string; cleanup: () => Promise<void>; isTemp: boolean }> => {
  if (media.path) {
    return { path: media.path, cleanup: async () => {}, isTemp: false };
  }

  if (media.url) {
    const tempPath = await downloadToTempFile(media.url);
    return {
      path: tempPath,
      cleanup: async () => {
        try {
          if (fs.existsSync(/* turbopackIgnore: true */ tempPath)) {
            fs.unlinkSync(/* turbopackIgnore: true */ tempPath);
          }
        } catch {
          // Ignore cleanup errors
        }
      },
      isTemp: true,
    };
  }

  throw new Error("Media must have either a path or url");
};

/**
 * Resolves a video's thumbnail to a local file path.
 * Similar to resolveMediaPath but for video thumbnails.
 */
export const resolveThumbnailPath = async (
  video: Video,
): Promise<{ path: string | undefined; cleanup: () => Promise<void>; isTemp: boolean }> => {
  if (video.thumbnailPath) {
    return { path: video.thumbnailPath, cleanup: async () => {}, isTemp: false };
  }

  if (video.thumbnailUrl) {
    const tempPath = await downloadToTempFile(video.thumbnailUrl);
    return {
      path: tempPath,
      cleanup: async () => {
        try {
          if (fs.existsSync(/* turbopackIgnore: true */ tempPath)) {
            fs.unlinkSync(/* turbopackIgnore: true */ tempPath);
          }
        } catch {
          // Ignore cleanup errors
        }
      },
      isTemp: true,
    };
  }

  return { path: undefined, cleanup: async () => {}, isTemp: false };
};

/**
 * Helper class to manage multiple temp files and clean them up together
 */
export class TempFileManager {
  private cleanupFunctions: (() => Promise<void>)[] = [];

  add(cleanup: () => Promise<void>): void {
    this.cleanupFunctions.push(cleanup);
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.cleanupFunctions.map((fn) => fn()));
    this.cleanupFunctions = [];
  }
}

/**
 * Resolves a media item to a public URL.
 * If the media has a url, returns it directly.
 * If the media has a path, uploads it using the provided upload function.
 * Returns the URL and an optional cleanup key for the uploaded file.
 */
export const resolveMediaUrl = async (
  media: Media,
  uploadFile: (filePath: string, key: string) => Promise<string>,
): Promise<{ url: string; uploadedKey?: string }> => {
  if (media.url) {
    return { url: media.url };
  }

  if (media.path) {
    const key = `${uuidv7()}_${path.basename(media.path)}`;
    const url = await uploadFile(media.path, key);
    return { url, uploadedKey: key };
  }

  throw new Error("Media must have either a path or url");
};
