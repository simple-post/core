import { BadRequestError } from "@/lib/utils/errors";

export class UnconfirmedCommentError extends Error {
  constructor() {
    super("Unconfirmed platform response");
  }
}
const objectId = /^\d{1,40}(?:_\d{1,40})?$/u;
export type CommentChange = "hide" | "restore" | "delete" | "edit" | "create";

// IDs and login mode come from owned records, never from a browser-supplied Graph path.
export async function changeComment(
  login: "facebook" | "instagram" | "instagram-page",
  token: string,
  id: string,
  action: CommentChange,
  message?: string,
) {
  if (!objectId.test(id)) throw new BadRequestError("Invalid comment target.");
  const facebook = login === "facebook";
  if ((action === "hide" || action === "restore") && facebook) throw new BadRequestError("Invalid action.");
  if ((action === "edit" || action === "create") && (!facebook || !message?.trim()))
    throw new BadRequestError("Invalid Page comment.");
  const host = login === "instagram" ? "graph.instagram.com" : "graph.facebook.com";
  const path = id + (action === "create" ? "/comments" : "");
  const response = await fetch(`https://${host}/v25.0/${path}`, {
    method: action === "delete" ? "DELETE" : "POST",
    headers: { Authorization: "Bearer " + token },
    body:
      action === "delete"
        ? undefined
        : new URLSearchParams(
            action === "hide" || action === "restore" ? { hide: String(action === "hide") } : { message: message! },
          ),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  }).catch(() => {
    throw new UnconfirmedCommentError();
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || [10, 190, 200].includes(result?.error?.code))
      throw new BadRequestError("Check comment permissions and reconnect the account.");
    if (response.status === 429) throw new BadRequestError("Rate limit reached. Try again later.");
    if (response.status === 400)
      throw new BadRequestError("The platform rejected this action. Check the original post.");
  }
  if (response.ok) {
    if (action === "create" && typeof result?.id === "string" && objectId.test(result.id)) return result.id as string;
    if (action !== "create" && (result === true || result?.success === true)) return id;
  }
  throw new UnconfirmedCommentError();
}
