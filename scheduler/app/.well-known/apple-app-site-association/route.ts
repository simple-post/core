/** Allows Apple's authentication session to deliver HTTPS callbacks to SimplePost for iOS. */
export function GET() {
  return Response.json(
    { webcredentials: { apps: ["32GG6NDK8P.com.creafexlab.simplepost"] } },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
