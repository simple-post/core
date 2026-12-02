/** Allows Apple's authentication session to deliver HTTPS callbacks to SimplePost for iOS. */
const appID = "32GG6NDK8P.com.creafexlab.simplepost";

export function GET() {
  return Response.json(
    {
      webcredentials: { apps: [appID] },
      applinks: {
        details: [
          {
            appIDs: [appID],
            components: [
              { "/": "/import" },
              { "/": "/workspace-invitation" },
              { "/": "/invite/*" },
              { "/": "/schedule", "?": { fromPhoto: "?*" } },
            ],
          },
        ],
      },
    },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
