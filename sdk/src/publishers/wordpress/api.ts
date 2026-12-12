import { PostError, PostErrorType } from "../../types";

import type { WordPressOptionsWithCredentials } from "../../types/post";

export type WordPressCredentials = WordPressOptionsWithCredentials["credentials"];

export function wordPressId(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === "string" && /^[1-9]\d{0,18}$/u.test(value) ? value : undefined;
}

export function siteUrl(siteId: string): string {
  if (!wordPressId(siteId))
    throw new PostError(PostErrorType.CREDENTIALS_ERROR, "WordPress.com requires a numeric site ID.");
  return `https://public-api.wordpress.com/rest/v1.1/sites/${siteId}`;
}

export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (/^https?:$/u.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

// WordPress treats post bodies and comments as HTML and expands shortcodes.
export function literal(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("[", "&#91;")
    .replaceAll("]", "&#93;");
}

export class WordPressError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    super(`WordPress.com request failed (HTTP ${status}).`);
    this.response = { status };
  }
}

export async function requestWordPress<T>(
  credentials: WordPressCredentials,
  path: string,
  opts: {
    signal?: AbortSignal;
    body?: URLSearchParams | FormData;
    timeout?: number;
  } = {},
): Promise<T> {
  opts.signal?.throwIfAborted();
  const url = siteUrl(credentials.siteId) + path;
  const timeout = AbortSignal.timeout(opts.timeout ?? 15_000);
  const response = await fetch(url, {
    method: opts.body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
    body: opts.body,
    cache: "no-store",
    redirect: "error",
    signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
  }).catch(() => {
    opts.signal?.throwIfAborted();
    throw new Error("Could not reach WordPress.com.");
  });
  if (!response.ok) throw new WordPressError(response.status);
  const data = await response.json().catch(() => {});
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error)
    throw new Error("Invalid WordPress.com response.");
  return data as T;
}

interface Site {
  ID?: number;
  name?: string;
  URL?: string;
  capabilities?: { publish_posts?: boolean; upload_files?: boolean };
  subscribers_count?: number;
  post_count?: number;
}

export async function readSite(credentials: WordPressCredentials, signal?: AbortSignal): Promise<Site> {
  const site = await requestWordPress<Site>(
    credentials,
    "?fields=ID,name,URL,capabilities,subscribers_count,post_count",
    { signal },
  );
  if (wordPressId(site.ID) !== credentials.siteId)
    throw new PostError(
      PostErrorType.CREDENTIALS_ERROR,
      "WordPress.com returned a different site. Reconnect this account.",
    );
  return site;
}

/** Resolve only the site authorized by the code exchange. Never use a caller-provided origin. */
export async function resolveWordPressSite(accessToken: string, token: unknown) {
  const siteId = wordPressId((token as { blog_id?: unknown } | null)?.blog_id);
  if (!siteId || !accessToken) throw new Error("Authorize one WordPress.com site before connecting.");
  const site = await readSite({ siteId, accessToken });
  const url = safeUrl(site.URL);
  if (!url || site.capabilities?.publish_posts !== true)
    throw new Error("Choose a WordPress.com site where you can publish posts.");
  const username = new URL(url).hostname;
  return { siteId, username, displayName: site.name?.trim() || username };
}
