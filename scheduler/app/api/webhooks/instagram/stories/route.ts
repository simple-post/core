import { receiveStories } from "@/lib/social/story-replies";
export function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  if (
    !process.env.INSTAGRAM_STORY_VERIFY_TOKEN ||
    query.get("hub.mode") !== "subscribe" ||
    query.get("hub.verify_token") !== process.env.INSTAGRAM_STORY_VERIFY_TOKEN
  )
    return new Response(null, { status: 403 });
  return new Response(query.get("hub.challenge"), { headers: { "Content-Type": "text/plain" } });
}
export async function POST(req: Request) {
  if (Number(req.headers.get("content-length")) > 1_000_000) return new Response(null, { status: 413 });
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > 1_000_000) return new Response(null, { status: 413 });
  const status = await receiveStories(raw, req.headers.get("x-hub-signature-256") ?? "");
  return new Response(null, { status });
}
