import { likeSocialItem, listSocialPostComments, replyToSocialComment } from "@simple-post/sdk";
import { Router } from "express";

import { inboxRequests } from "./inbox.openapi.js";

import { getAccountById } from "../config/accounts.js";
import { BadRequestError, handleApiError, ValidationError } from "../utils/errors.js";

import type { ConfiguredAccount } from "../config/accounts.js";
import type { SocialActivityAccount } from "@simple-post/sdk";

const router = Router();

// Raw credentials and provider-specific reply references never cross the HTTP boundary.
function connectedAccount(account: ConfiguredAccount): SocialActivityAccount {
  const c = account.credentials;
  const base = { accountId: account.id, platform: account.platform, username: account.username, credentials: c };
  if (account.platform === "discord" && typeof c.botToken === "string" && typeof c.channelId === "string") {
    return { ...base, platformAccountId: c.channelId, accessToken: c.botToken };
  }
  if (
    account.platform === "lemmy" &&
    typeof c.accessToken === "string" &&
    typeof c.community === "string" &&
    typeof c.instanceUrl === "string"
  ) {
    return { ...base, platformAccountId: account.platformAccountId ?? account.id, accessToken: c.accessToken };
  }
  if (account.platform === "github" && typeof c.accessToken === "string")
    return { ...base, accessToken: c.accessToken, platformAccountId: account.platformAccountId ?? account.id };
  if (account.platform === "farcaster" && typeof c.accessToken === "string")
    return { ...base, accessToken: c.accessToken, platformAccountId: String(c.fid) };
  if (account.platform === "nostr" && typeof c.accessToken === "string" && Array.isArray(c.relays))
    return { ...base, accessToken: c.accessToken, platformAccountId: account.platformAccountId ?? account.id };
  if (account.platform === "hive" && typeof c.postingKey === "string" && typeof c.username === "string") {
    if (account.platformAccountId && account.platformAccountId !== c.username)
      throw new BadRequestError("Hive account mismatch.");
    return {
      ...base,
      accessToken: c.postingKey,
      username: c.username,
      platformAccountId: c.username,
      credentials: { username: c.username },
    };
  }
  if (account.platform === "matrix" && typeof c.accessToken === "string")
    return { ...base, accessToken: c.accessToken, platformAccountId: account.platformAccountId ?? account.id };
  if (account.platform === "discourse" && typeof c.username === "string" && typeof c.apiKey === "string") {
    return {
      ...base,
      platformAccountId: account.platformAccountId ?? account.id,
      username: c.username,
      accessToken: c.apiKey,
    };
  }
  if (account.platform === "wordpress" && typeof c.siteId === "string" && typeof c.accessToken === "string") {
    return { ...base, platformAccountId: c.siteId, accessToken: c.accessToken };
  }
  if (
    (account.platform === "mastodon" || account.platform === "misskey") &&
    typeof c.instanceUrl === "string" &&
    typeof c.accessToken === "string"
  ) {
    return { ...base, platformAccountId: account.platformAccountId ?? account.id, accessToken: c.accessToken };
  }
  if (
    account.platform === "peertube" &&
    typeof c.instanceUrl === "string" &&
    typeof c.accessToken === "string" &&
    typeof c.channelId === "number" &&
    typeof c.channelName === "string"
  ) {
    return { ...base, platformAccountId: account.platformAccountId ?? account.id, accessToken: c.accessToken };
  }
  if (
    account.platform === "steem" &&
    typeof c.username === "string" &&
    typeof c.postingKey === "string" &&
    (!account.platformAccountId || account.platformAccountId === c.username)
  ) {
    return { ...base, username: c.username, platformAccountId: c.username, accessToken: c.postingKey };
  }
  if (account.platform === "vimeo" && typeof c.accessToken === "string") {
    return { ...base, platformAccountId: account.platformAccountId ?? account.id, accessToken: c.accessToken };
  }
  throw new BadRequestError("Inbox is unavailable for this account configuration.");
}

for (const action of Object.keys(inboxRequests) as Array<keyof typeof inboxRequests>) {
  router.post("/" + action, async (req, res): Promise<void> => {
    try {
      const input = inboxRequests[action].safeParse(req.body);
      if (!input.success) throw new ValidationError(input.error.issues);
      const params = input.data;
      const saved = getAccountById(params.accountId);
      if (!saved) throw new BadRequestError("Unknown account.");
      const account = connectedAccount(saved);
      // Re-read the specified page for mutations. This stateless server has no
      // trusted comment store, and client-supplied reply metadata is unsafe.
      const result = await listSocialPostComments(
        account,
        { nativePostId: params.postId },
        { cursor: params.cursor, limit: params.limit }
      );
      if (!result.ok) {
        res.json(result);
        return;
      }
      if (!("itemId" in params)) {
        const items = result.data.data.map(({ replyTarget: _private, ...item }) => item);
        res.json({ ok: true, data: { ...result.data, data: items } });
        return;
      }
      const target = result.data.data.find((item) => item.nativeId === params.itemId);
      if (!target) throw new BadRequestError("Comment is no longer on this page. Refresh before acting.");
      if ("text" in params && typeof params.text === "string") {
        if (!target.canReply) throw new BadRequestError("Cannot reply to this comment.");
        res.json(await replyToSocialComment({ account, target, text: params.text }));
      } else {
        if (!target.canLike) throw new BadRequestError("Cannot like this comment.");
        res.json(await likeSocialItem({ account, target }));
      }
    } catch (error) {
      handleApiError(error, res);
    }
  });
}

export default router;
