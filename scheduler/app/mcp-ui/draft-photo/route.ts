import { resolveDraftTexture } from "@/lib/mcp/extensions/video-preview";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request) {
  const texture = await resolveDraftTexture(new URL(request.url).searchParams).catch(() => undefined);
  if (!texture) return new Response(null, { status: 404, headers });
  return new Response(texture.bytes, { headers: { ...headers, "Content-Type": texture.type } });
}
