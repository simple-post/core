# YouTube

Google requires SimplePost to keep YouTube in the signed-in web app. The MCP server, hosted API, CLI and external AI connectors cannot prepare, schedule or publish YouTube videos or access YouTube data. [Add YouTube to a scheduled post](https://docs.simplepost.social/youtube-web-app).

The public API and CLI exclude YouTube. Requests targeting a YouTube account return `YOUTUBE_NOT_SUPPORTED`.

The maintained [YouTube guide](https://docs.simplepost.social/youtube) covers credentials, examples, and platform limits. For hosted users, start with [account connection requirements](https://docs.simplepost.social/accounts#youtube).

Platform tables distinguish published SDK behavior from current hosted/core behavior. See [release scope](https://docs.simplepost.social/release-policy#published-packages-and-hosted-features) before using main-branch capabilities with an npm release.
