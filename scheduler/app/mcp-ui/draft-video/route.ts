import { uploadDraftVideo } from "@/lib/mcp/extensions/video-upload";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export function OPTIONS() {
  return new Response(null, { status: 204, headers });
}

export async function POST(request: Request) {
  const result = await uploadDraftVideo(request).catch(() => undefined);
  return result ? Response.json(result, { headers }) : new Response(null, { status: 400, headers });
}
