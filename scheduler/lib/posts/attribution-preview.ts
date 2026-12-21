import { sourceCopy, type SourceCopy } from "@/lib/i18n/source-copy";

export function attributionPreview(options: Record<string, unknown> = {}, copy: SourceCopy = sourceCopy): string[] {
  const lines: string[] = [];
  const mention = copy("Mention");
  const tag = copy("Media tag");
  for (const [key, label] of [
    ["linkedinMentions", mention],
    ["facebookMentions", mention],
    ["instagramTags", tag],
    ["userTags", tag],
    ["facebookTags", tag],
    ["taggedUserIds", tag],
    ["collaborators", copy("Collaborator invitation")],
  ]) {
    const values = options[key];
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      if (typeof value === "string" && value)
        lines.push(
          copy("{{label}} · {{name}}", {
            label,
            name: key === "collaborators" ? "@" + value.replace(/^@/u, "") : value,
          }),
        );
      if (!value || typeof value !== "object") continue;
      if (typeof value.name === "string" && value.name)
        lines.push(
          copy("{{label}} · {{name}} ({{id}})", {
            label,
            name: value.name,
            id: String(value.urn ?? value.pageId ?? ""),
          }),
        );
      if ((key === "userTags" || Number.isInteger(value.mediaIndex)) && (value.username || value.userId))
        lines.push(
          copy("Attachment {{number}} · {{label}} · {{name}}", {
            number: (value.mediaIndex ?? 0) + 1,
            label,
            name: value.username ? "@" + String(value.username).replace(/^@/u, "") : String(value.userId),
          }),
        );
    }
  }
  return lines;
}
