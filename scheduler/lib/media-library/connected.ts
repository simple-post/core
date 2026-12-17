import { LinkError } from "@/lib/partner/protocol";

// Only references cross the namespace boundary. Titles, captions, URLs,
// platform names, idempotency keys and other text must round-trip verbatim.
const references = new Set([
  "id",
  "albumId",
  "assetId",
  "sectionId",
  "uploadId",
  "galleryId",
  "beforeAssetId",
  "from",
  "assetIds",
  "sectionIds",
  "ids",
  "groups",
  "messageId",
  "jobId",
]);
const prefix = "photo:";
function mapReferences(value: unknown, visit: (id: string) => string, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => mapReferences(item, visit, key));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, mapReferences(item, visit, field)]));
  return typeof value === "string" && references.has(key) ? visit(value) : value;
}
export function photoCommand(input: Record<string, unknown>, workspaceId?: string | null) {
  let connected = input.action === "directory";
  let local = false;
  const command = mapReferences(input, (id) => {
    if (id.startsWith(prefix)) {
      connected = true;
      return id.slice(prefix.length);
    }
    local = true;
    return id;
  });
  if (!connected) return null;
  if (workspaceId || local) throw new LinkError("Choose files and an album in the same library.", 403);
  return { action: "liveMedia", command };
}
export function photoResult(value: unknown) {
  return mapReferences(value, (id) => prefix + id);
}
