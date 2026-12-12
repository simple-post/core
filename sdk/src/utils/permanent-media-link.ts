import type { Media } from "../types/post";

// The resolver may replace the URL with a temporary copy for another target.
// Keep the original URL across object spreads without trusting JSON metadata.
const source = Symbol("permanent-media-link");
type LinkedMedia = Media & { [source]?: string | null };

export function rememberPermanentLink(media: LinkedMedia, url: string | undefined) {
  media[source] = url ?? null;
}

export function permanentLink(media: LinkedMedia) {
  return source in media ? (media[source] ?? undefined) : media.url;
}
