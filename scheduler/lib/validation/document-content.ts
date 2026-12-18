export function hasDocumentMedia(content: {
  media?: Array<{ type?: string }>;
  thread?: Array<{ media?: Array<{ type?: string }> }>;
  accountOverrides?: Record<
    string,
    { media?: Array<{ type?: string }>; thread?: Array<{ media?: Array<{ type?: string }> }> } | undefined
  >;
}): boolean {
  if (content.media?.some((item) => item.type === "document")) return true;
  if (content.thread?.some((segment) => segment.media?.some((item) => item.type === "document"))) return true;
  for (const override of Object.values(content.accountOverrides ?? {})) {
    if (override?.media?.some((item) => item.type === "document")) return true;
    if (override?.thread?.some((segment) => segment.media?.some((item) => item.type === "document"))) return true;
  }
  return false;
}
