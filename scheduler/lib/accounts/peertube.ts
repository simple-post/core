import type { ConnectedAccount } from "@/types";

// Bind credentials to the server and channel selected at connection time.
// A stale or mismatched metadata record must never reroute an access or refresh token.
export function peerTubeDestination(account: ConnectedAccount) {
  const metadata = account.tokenMetadata;
  if (!metadata || typeof metadata !== "object") return null;
  const { instanceUrl, channelName, channelId, accountId } = metadata as Record<string, unknown>;
  if (
    typeof instanceUrl !== "string" ||
    typeof channelName !== "string" ||
    typeof channelId !== "number" ||
    typeof accountId !== "number" ||
    account.platformAccountId !== `${instanceUrl}#${channelId}`
  )
    return null;
  return { instanceUrl, channelName, channelId, accountId };
}
