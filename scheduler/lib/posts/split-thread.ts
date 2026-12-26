import { isThreadCapablePlatform, mapPlatformName } from "@simple-post/sdk/platform-names";
import { getValidationRulesForPlatform, getXTextLength, MAX_THREAD_SEGMENTS } from "@simple-post/sdk/validation";

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

// Keep the first attachment on the root. Replies have a separate text budget on Telegram.
export function threadBudget(platforms: string[], media: boolean) {
  const targets = [...new Set(platforms.map((name) => mapPlatformName(name)))];
  if (targets.length === 0 || !targets.every((target) => isThreadCapablePlatform(target))) return;
  const limits = targets.map((platform) => {
    const rules = getValidationRulesForPlatform(platform).text;
    const plain = rules?.standardMaxLength ?? rules?.maxLength ?? 0;
    return { platform, plain, root: media ? (rules?.maxCaptionLength ?? plain) : plain };
  });
  return (value: string, root: boolean) =>
    limits.every(({ platform, plain, root: caption }) => {
      const limit = root ? caption : plain;
      if (platform === "x") return getXTextLength(value) <= limit;
      if (value.length <= limit) return true;
      return platform === "bluesky" && [...segmenter.segment(value)].length <= limit;
    });
}

// Binary search on grapheme boundaries, treating complete URLs as indivisible.
// Prefer natural breaks over a hard cut. Never return partial output on failure.
export function splitThread(text: string, fits: NonNullable<ReturnType<typeof threadBudget>>, max?: number | null) {
  const limit = Math.min(max ?? Infinity, MAX_THREAD_SEGMENTS + 1);
  const parts: string[] = [];
  let rest = text.trim();
  while (rest) {
    if (parts.length >= limit) return { error: "limit" } as const;
    const root = parts.length === 0;
    if (fits(rest, root)) {
      parts.push(rest);
      break;
    }
    const offsets = [0];
    for (const token of rest.matchAll(/https?:\/\/\S+|(?:(?!https?:\/\/)[\s\S])+/giu)) {
      if (/^https?:\/\//iu.test(token[0])) offsets.push(token.index + token[0].length);
      else
        for (const { segment, index } of segmenter.segment(token[0]))
          offsets.push(token.index + index + segment.length);
    }
    let low = 0,
      high = offsets.length - 1;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (fits(rest.slice(0, offsets[mid]), root)) low = mid;
      else high = mid;
    }
    if (!low) return { error: "oversize" } as const;
    const chunk = rest.slice(0, offsets[low]);
    let cut = chunk.length;
    for (const separator of [/\n\s*\n/gu, /[.!?。！？]\s+/gu, /\s+/gu]) {
      const last = [...chunk.matchAll(separator)].at(-1);
      if (last && last.index + last[0].length >= chunk.length * 0.55) {
        cut = last.index + last[0].length;
        break;
      }
    }
    const part = chunk.slice(0, cut).trimEnd();
    if (!part || !fits(part, root)) return { error: "oversize" } as const;
    parts.push(part);
    rest = rest.slice(cut).trimStart();
  }
  return { parts };
}
