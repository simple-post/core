import { createHmac, timingSafeEqual } from "node:crypto";

import { receiveInstagramMention } from "@/lib/social/activity";

function equal(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const token = process.env.INSTAGRAM_MENTIONS_VERIFY_TOKEN;
  const challenge = query.get("hub.challenge");
  return token &&
    challenge &&
    query.get("hub.mode") === "subscribe" &&
    equal(query.get("hub.verify_token") ?? "", token)
    ? new Response(challenge, { headers: { "Content-Type": "text/plain" } })
    : new Response(null, { status: 403 });
}

export async function POST(request: Request) {
  const secret = process.env.FACEBOOK_CLIENT_SECRET;
  const signature = request.headers.get("x-hub-signature-256") ?? "";
  if (!secret || !/^sha256=[a-f0-9]{64}$/u.test(signature)) return new Response(null, { status: 403 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1024 * 1024) {
      await reader.cancel();
      return new Response(null, { status: 413 });
    }
    chunks.push(Buffer.from(value));
  }
  const bytes = Buffer.concat(chunks);
  if (!equal(signature, "sha256=" + createHmac("sha256", secret).update(bytes).digest("hex")))
    return new Response(null, { status: 403 });
  let body;
  try {
    body = JSON.parse(bytes.toString("utf8"));
  } catch {
    return new Response(null, { status: 400 });
  }
  const id = (value: unknown): value is string => typeof value === "string" && /^\d{1,32}$/u.test(value);
  // Meta normally sends an object; the webhook examples also allow a batch of envelopes.
  for (const envelope of Array.isArray(body) ? body : [body]) {
    if (envelope?.object !== "instagram" || !Array.isArray(envelope.entry)) continue;
    for (const entry of envelope.entry) {
      if (!id(entry?.id) || !Array.isArray(entry.changes)) continue;
      for (const change of entry.changes) {
        const value = change?.value;
        if (
          change?.field === "mentions" &&
          id(value?.media_id) &&
          (value.comment_id === undefined || id(value.comment_id))
        )
          await receiveInstagramMention(entry.id, value.media_id, value.comment_id);
      }
    }
  }
  return new Response(null, { status: 200 });
}
