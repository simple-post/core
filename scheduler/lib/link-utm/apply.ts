import { normalizeLinkUtm, type LinkUtm } from "./schema";

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;

const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function count(value: string, char: string): number {
  let total = 0;
  for (const item of value) if (item === char) total += 1;
  return total;
}

/** Sentence punctuation and unmatched closers stay outside the URL. */
function detachTrailingPunctuation(raw: string): { url: string; suffix: string } {
  let url = raw;
  let suffix = "";
  while (url.length > 0) {
    const last = url.at(-1);
    if (last && ",.;:!?".includes(last)) {
      suffix = last + suffix;
      url = url.slice(0, -1);
      continue;
    }
    const opener = last ? CLOSERS[last] : undefined;
    if (last && opener && count(url, last) > count(url, opener)) {
      suffix = last + suffix;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return { url, suffix };
}

const PARAMS = [
  ["source", "utm_source"],
  ["medium", "utm_medium"],
  ["campaign", "utm_campaign"],
  ["content", "utm_content"],
  ["term", "utm_term"],
] as const;

function withCampaignParams(url: string, utm: LinkUtm): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;
  let changed = false;
  for (const [field, key] of PARAMS) {
    const value = utm[field];
    if (!value || parsed.searchParams.get(key) === value) continue;
    parsed.searchParams.set(key, value);
    changed = true;
  }
  return changed ? parsed.toString() : url;
}

/** Add the post's campaign parameters to each http(s) link. Other text is unchanged. */
export function applyLinkUtm(text: string, utm: LinkUtm | null | undefined): string {
  if (!utm) return text;
  return text.replaceAll(URL_PATTERN, (raw) => {
    const { url, suffix } = detachTrailingPunctuation(raw);
    return withCampaignParams(url, utm) + suffix;
  });
}

type Taggable = {
  message?: string | null;
  thread?: Array<{ message?: string | null }> | null;
  accountOverrides?: Record<
    string,
    { message?: string | null; thread?: Array<{ message?: string | null }> | null }
  > | null;
};

function tagMessage<T extends { message?: string | null }>(segment: T, utm: LinkUtm): T {
  if (typeof segment.message !== "string" || !segment.message) return segment;
  const message = applyLinkUtm(segment.message, utm);
  return message === segment.message ? segment : { ...segment, message };
}

/** Return post text with campaign parameters on its links. The input is not mutated. */
export function tagPostContent<T extends Taggable>(content: T, utm: LinkUtm | null | undefined): T {
  const campaign = normalizeLinkUtm(utm);
  if (!campaign) return content;
  const message = typeof content.message === "string" ? applyLinkUtm(content.message, campaign) : content.message;
  const thread = content.thread?.map((segment) => tagMessage(segment, campaign));
  const accountOverrides = content.accountOverrides
    ? Object.fromEntries(
        Object.entries(content.accountOverrides).map(([id, override]) => [
          id,
          {
            ...tagMessage(override, campaign),
            thread: override.thread?.map((segment) => tagMessage(segment, campaign)),
          },
        ]),
      )
    : content.accountOverrides;
  return { ...content, message, thread, accountOverrides };
}

type FittedSegment = { media?: unknown };
type Fitted = {
  thread?: FittedSegment[] | null;
  accountOverrides?: Record<string, { media?: unknown; thread?: FittedSegment[] | null }> | null;
};

/**
 * Image fitting rewrites the content it validates in place. Tagged links make that
 * content a copy, so carry its media back to the post that will be saved.
 */
export function keepFittedMedia(saved: Fitted, tagged: Fitted): void {
  const copySegments = (target?: FittedSegment[] | null, source?: FittedSegment[] | null) =>
    target?.forEach((segment, index) => {
      if (source?.[index]?.media) segment.media = source[index].media;
    });
  copySegments(saved.thread, tagged.thread);
  for (const [id, override] of Object.entries(saved.accountOverrides ?? {})) {
    const source = tagged.accountOverrides?.[id];
    if (source?.media) override.media = source.media;
    copySegments(override.thread, source?.thread);
  }
}
