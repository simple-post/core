import axios from "axios";

import { isRecord, record, string, type JsonRecord } from "../../social/shared";
import { publicInstanceLookup, publicInstanceOrigin } from "../../utils/public-instance";

import type { PeerTubeOptions } from "../../types/post";
import type FormData from "form-data";

export type PeerTubeCredentials = NonNullable<PeerTubeOptions["credentials"]>;
type Session = Pick<PeerTubeCredentials, "instanceUrl" | "accessToken">;
type Destination = Omit<PeerTubeCredentials, "accessToken">;
export const videoUuid = (id: unknown): id is string =>
  typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(id);
export const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const channelHandle = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9._-]{1,120}$/iu.test(value) && !/^\.+$/u.test(value);

export class PeerTubeError extends Error {
  constructor(
    readonly status?: number,
    readonly retryAfterSeconds?: number,
  ) {
    const messages: Record<number, string> = {
      401: "Reconnect PeerTube with a fresh session.",
      403: "Check permission to manage this PeerTube channel.",
      404: "PeerTube could not find this video.",
      429: "PeerTube rate limit reached. Try again later.",
      413: "PeerTube upload exceeds your storage quota or file size limit.",
    };
    super(messages[status ?? 0] ?? "PeerTube did not confirm the request.");
    this.name = "PeerTubeError";
  }
}

export function parsePeerTubeCredentials(value: unknown): PeerTubeCredentials {
  const c = record(value);
  if (
    !string(c.instanceUrl) ||
    !string(c.accessToken) ||
    !channelHandle(c.channelName) ||
    !positiveId(c.channelId) ||
    (c.accountId !== undefined && !positiveId(c.accountId))
  )
    throw new PeerTubeError(401);
  return { ...c, instanceUrl: publicInstanceOrigin(String(c.instanceUrl), "PeerTube") } as PeerTubeCredentials;
}

export async function peerTubeRequest(
  auth: Partial<Session> & { instanceUrl: string },
  path: string,
  {
    data,
    signal,
    method,
  }: { data?: JsonRecord | URLSearchParams | FormData; signal?: AbortSignal; method?: "PUT" } = {},
): Promise<JsonRecord> {
  const instance = publicInstanceOrigin(auth.instanceUrl, "PeerTube");
  const upload = path === "videos/upload";
  const timeout = upload ? 600_000 : 15_000;
  const deadline = AbortSignal.timeout(timeout);
  try {
    const response = await axios.request<unknown>({
      url: `${instance}/api/v1/${path}`,
      method: method ?? (data ? "POST" : "GET"),
      data,
      headers: {
        Accept: "application/json",
        ...(auth.accessToken && { Authorization: `Bearer ${auth.accessToken}` }),
        ...(data instanceof URLSearchParams && { "Content-Type": "application/x-www-form-urlencoded" }),
      },
      lookup: publicInstanceLookup,
      proxy: false,
      maxRedirects: 0,
      maxContentLength: 4 * 1024 * 1024,
      maxBodyLength: upload ? Infinity : 128 * 1024,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      timeout,
      validateStatus: () => true,
    });
    if (response.status < 200 || response.status >= 300) {
      const after = Number(response.headers?.["retry-after"]);
      throw new PeerTubeError(response.status, Number.isFinite(after) && after > 0 ? after : undefined);
    }
    if (response.status === 204 && method === "PUT") return {};
    if (!isRecord(response.data)) throw new PeerTubeError();
    return response.data;
  } catch (error) {
    // Axios errors and provider messages can include tokens or video contents.
    if (error instanceof PeerTubeError) throw error;
    signal?.throwIfAborted();
    throw new PeerTubeError();
  }
}

async function exchange(instanceUrl: string, refreshToken: string) {
  if (!refreshToken || /\s/u.test(refreshToken)) throw new PeerTubeError(401);
  const local = await peerTubeRequest({ instanceUrl }, "oauth-clients/local");
  const clientId = string(local.client_id);
  const clientSecret = string(local.client_secret);
  if (!clientId || !clientSecret) throw new PeerTubeError(401);
  const issued = Date.now();
  const data = await peerTubeRequest({ instanceUrl }, "users/token", {
    data: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  const accessToken = string(data.access_token);
  const rotated = string(data.refresh_token);
  if (
    !accessToken ||
    !rotated ||
    !positiveId(data.expires_in) ||
    !positiveId(data.refresh_token_expires_in) ||
    data.expires_in > 31_536_000 ||
    data.refresh_token_expires_in > 315_360_000
  )
    throw new PeerTubeError(401);
  return {
    accessToken,
    refreshToken: rotated,
    expiresAt: new Date(issued + data.expires_in * 1000),
    refreshTokenExpiresAt: new Date(issued + data.refresh_token_expires_in * 1000),
  };
}

async function ownedChannel(auth: Session, name: string, signal?: AbortSignal) {
  if (!channelHandle(name)) throw new PeerTubeError(403);
  const me = await peerTubeRequest(auth, "users/me", { signal });
  const account = record(me.account);
  const channels = Array.isArray(me.videoChannels) ? me.videoChannels.map((row) => record(row)) : [];
  const channel = channels.find((item) => item.name === name);
  if (
    me.blocked === true ||
    !channel ||
    channel.isLocal === false ||
    !positiveId(channel.id) ||
    !positiveId(account.id) ||
    !string(account.name) ||
    (channel.ownerAccountId != null && channel.ownerAccountId !== account.id) ||
    (channel.ownerAccount && record(channel.ownerAccount).id !== account.id)
  )
    throw new PeerTubeError(403);
  return { me, channel, accountName: String(account.name), channelId: channel.id, accountId: account.id };
}

export async function verifyPeerTubeAccount(auth: PeerTubeCredentials, signal?: AbortSignal) {
  const profile = await ownedChannel(auth, auth.channelName, signal);
  if (profile.channelId !== auth.channelId || (auth.accountId !== undefined && profile.accountId !== auth.accountId))
    throw new PeerTubeError(403);
  return profile;
}

export async function connectPeerTube(input: { instanceUrl: string; refreshToken: string; channelName: string }) {
  const instanceUrl = publicInstanceOrigin(input.instanceUrl, "PeerTube");
  const channelName = input.channelName.trim();
  if (!channelHandle(channelName)) throw new PeerTubeError(403);
  const tokens = await exchange(instanceUrl, input.refreshToken);
  const { channel, channelId, accountId } = await ownedChannel(
    { instanceUrl, accessToken: tokens.accessToken },
    channelName,
  );
  return {
    ...tokens,
    platformAccountId: `${instanceUrl}#${channelId}`,
    username: `${channelName}@${new URL(instanceUrl).hostname}`,
    displayName:
      string(channel.displayName)
        ?.replaceAll(/\p{Cc}/gu, " ")
        .slice(0, 200) || channelName,
    destination: { instanceUrl, channelName, channelId, accountId },
  };
}

export async function refreshPeerTube(metadata: Record<string, unknown>, refreshToken: string) {
  const { instanceUrl, channelId, channelName, accountId } = metadata;
  if (
    typeof instanceUrl !== "string" ||
    !positiveId(channelId) ||
    !positiveId(accountId) ||
    !channelHandle(channelName)
  )
    throw new PeerTubeError(401);
  const destination: Destination = { instanceUrl, channelId, channelName, accountId };
  const tokens = await exchange(instanceUrl, refreshToken);
  try {
    await verifyPeerTubeAccount({ ...destination, accessToken: tokens.accessToken });
  } catch (error) {
    // PeerTube has revoked the previous refresh token. Preserve the replacement
    // on a temporary profile outage. Each write verifies the owner independently.
    if (!(error instanceof PeerTubeError)) throw error;
    const status = error.status;
    if (status !== undefined && status !== 408 && status !== 429 && status < 500) throw error;
  }
  return tokens;
}

export async function ownedVideo(auth: PeerTubeCredentials, uuid: string, signal?: AbortSignal) {
  if (!videoUuid(uuid)) throw new PeerTubeError(404);
  const result = await peerTubeRequest(auth, `videos/${uuid}`, { signal });
  const channel = record(result.channel);
  if (
    result.uuid !== uuid ||
    !positiveId(result.id) ||
    result.isLocal !== true ||
    channel.id !== auth.channelId ||
    channel.name !== auth.channelName ||
    (auth.accountId !== undefined && record(result.account).id !== auth.accountId)
  )
    throw new PeerTubeError(403);
  return { video: result, id: result.id };
}
