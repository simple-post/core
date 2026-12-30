import { timingSafeEqual } from "node:crypto";

import { appSettings } from "@/lib/config/runtime";
import { receiveInstagramComments, receiveInstagramMentions } from "@/lib/social/instagram-mentions";
import { receiveStories, webhookApps } from "@/lib/social/story-replies";

const MAX_BYTES = 1_000_000;

/** Meta keeps one Instagram callback URL per app, so every subscribed field arrives here. */
export function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const verifyToken = appSettings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ?? "";
  const token = Buffer.from(query.get("hub.verify_token") ?? "");
  const expected = Buffer.from(verifyToken);
  if (
    !verifyToken ||
    query.get("hub.mode") !== "subscribe" ||
    !query.get("hub.challenge") ||
    token.length !== expected.length ||
    !timingSafeEqual(token, expected)
  )
    return new Response(null, { status: 403 });
  return new Response(query.get("hub.challenge"), { headers: { "Content-Type": "text/plain" } });
}

async function readBody(req: Request) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function POST(req: Request) {
  const raw = await readBody(req);
  if (!raw) return new Response(null, { status: 413 });
  const apps = webhookApps(raw, req.headers.get("x-hub-signature-256") ?? "");
  if (!apps.direct && !apps.page) return new Response(null, { status: 403 });
  let payload: unknown;
  try {
    // Normalize numeric sender, recipient and Story IDs only after authenticating the exact bytes.
    payload = JSON.parse(raw.toString("utf8"), (key, value: unknown, context?: { source?: string }) =>
      key === "id" && typeof value === "number" ? context?.source : value,
    );
  } catch {
    return new Response(null, { status: 400 });
  }
  // Meta normally sends an object; its webhook examples also allow a batch of envelopes.
  for (const envelope of Array.isArray(payload) ? payload : [payload]) {
    await receiveStories(envelope, apps);
    if (apps.direct) await receiveInstagramComments(envelope);
    if (apps.page) await receiveInstagramMentions(envelope);
  }
  return new Response(null, { status: 200 });
}
