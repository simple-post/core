import { z } from "zod";

export const LINK_UTM_FIELDS = ["source", "medium", "campaign", "content", "term"] as const;

export type LinkUtmField = (typeof LINK_UTM_FIELDS)[number];

/** Campaign parameters stored on a post and applied to links when it is checked or published. */
export type LinkUtm = Partial<Record<LinkUtmField, string>>;

/** Composer state. Null means campaign links are off; empty strings are unsaved fields. */
export type LinkUtmDraft = Record<LinkUtmField, string> | null;

export const EMPTY_LINK_UTM_DRAFT: Record<LinkUtmField, string> = {
  source: "",
  medium: "",
  campaign: "",
  content: "",
  term: "",
};

const utmValue = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (value) => {
      return [...value].every((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code > 31 && code !== 127;
      });
    },
    {
      message: "Campaign parameters cannot include line breaks or control characters.",
    },
  );

export const LinkUtmSchema = z
  .object({
    source: utmValue.optional(),
    medium: utmValue.optional(),
    campaign: utmValue.optional(),
    content: utmValue.optional(),
    term: utmValue.optional(),
  })
  .refine((utm) => LINK_UTM_FIELDS.some((field) => utm[field]), {
    message: "Add at least one campaign parameter.",
  });

export const LINK_UTM_DESCRIPTION =
  "Campaign parameters added to http and https links in this post's text, thread, and per-account text. Keys map to utm_source, utm_medium, utm_campaign, utm_content, and utm_term. Existing query parameters stay; these values replace the same utm_* key. The saved text stays as written. Pass null on update to remove them.";

/** Drop blank fields. Returns null when nothing usable remains or the value is not a campaign object. */
export function normalizeLinkUtm(value: unknown): LinkUtm | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const field of LINK_UTM_FIELDS) {
    const item = source[field];
    if (typeof item === "string" && item.trim()) picked[field] = item;
  }
  const parsed = LinkUtmSchema.safeParse(picked);
  return parsed.success ? parsed.data : null;
}

export function linkUtmDraftFromStored(utm: LinkUtm | null | undefined): LinkUtmDraft {
  if (!utm) return null;
  return { ...EMPTY_LINK_UTM_DRAFT, ...utm };
}
