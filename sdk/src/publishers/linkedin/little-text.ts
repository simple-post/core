/**
 * Text for the `commentary` field of LinkedIn's Posts API, which uses the "little" format.
 * Characters reserved for mentions and templates need a backslash to appear as typed.
 * A `#` that starts a word with a letter in it stays bare, so LinkedIn still turns it into a hashtag.
 * The older ugcPosts endpoint takes plain text: do not use this there.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 */
export function linkedInLittleText(text: string): string {
  return text.replaceAll(
    /(?<hashtag>(?<![\p{L}\p{M}\p{N}_&/#])#(?=[\p{N}_]*\p{L}))|[#()*<>@[\\\]_{|}~]/gu,
    (character, hashtag?: string) => (hashtag ? character : `\\${character}`),
  );
}
