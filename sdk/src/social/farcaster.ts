import { failure, invalidRequest, page, pageLimit, record, string, uncertainWrite } from "./shared";

import {
  activeSigner,
  FarcasterError,
  getCast,
  hashValid,
  link,
  messages,
  parseCast,
  sameCast,
  type Credentials,
} from "../publishers/farcaster/client";
import { validateFarcasterContent } from "../publishers/farcaster/validation";
import { publishCast, reaction } from "../publishers/farcaster/write";

import type {
  SocialActivityAccount,
  SocialActivityCapability,
  SocialActivityPage,
  SocialActivityPostTarget,
  SocialActivityProvider,
  SocialActivityResult,
  SocialComment,
  SocialLike,
  SocialLikeRequest,
  SocialReply,
  SocialReplyRequest,
  SocialActivityErrorCode,
} from "../types/social";

function credentials(account: SocialActivityAccount): Credentials {
  const c = record(account.credentials);
  const fid = string(c.fid);
  if (!fid || fid !== account.platformAccountId) throw new FarcasterError(403);
  return { accessToken: account.accessToken, fid, instanceUrl: string(c.instanceUrl) ?? "" };
}

function failed<T>(error: unknown): SocialActivityResult<T> {
  if (!(error instanceof FarcasterError)) return failure("Farcaster", "transient", "Unable to read from Snapchain.");
  if (error.uncertain) return uncertainWrite("Farcaster");
  const codes: Record<number, SocialActivityErrorCode> = {
    400: "invalid_request",
    401: "authentication",
    403: "permission_required",
    404: "not_found",
    429: "rate_limited",
    502: "invalid_response",
  };
  return failure("Farcaster", codes[error.response.status] ?? "transient", error.message);
}
function displayText(cast: ReturnType<typeof parseCast>) {
  let text = cast.text;
  const { mentions, mentionsPositions, embeds } = cast.body;
  if (
    Array.isArray(mentions) &&
    Array.isArray(mentionsPositions) &&
    mentions.length === mentionsPositions.length &&
    mentions.length <= 10
  ) {
    // Farcaster offsets refer to UTF-8 bytes before mention handles are inserted.
    let bytes = Buffer.from(text);
    for (let i = mentions.length - 1; i >= 0; i--) {
      const pos = mentionsPositions[i];
      if (Number.isSafeInteger(pos) && pos >= 0 && pos <= bytes.length && Number.isSafeInteger(mentions[i]))
        bytes = Buffer.concat([
          bytes.subarray(0, pos),
          Buffer.from("@fid:" + String(mentions[i])),
          bytes.subarray(pos),
        ]);
    }
    text = bytes.toString("utf8");
  }
  if (!Array.isArray(embeds)) return text;
  const urls = embeds.slice(0, 4).flatMap((item) => {
    const embed = record(item);
    const hash = record(embed.castId).hash;
    if (hashValid(hash)) return [link(hash)];
    const url = string(embed.url);
    return url && /^https:\/\//iu.test(url) && url.length <= 256 ? [url] : [];
  });
  return [text, ...urls].filter(Boolean).join("\n");
}

async function verify(c: Credentials, target: SocialComment) {
  const fid = target.replyTarget?.fid;
  if (!hashValid(target.nativeId) || !hashValid(target.nativePostId) || typeof fid !== "number")
    throw new FarcasterError(400);
  const root = { fid: Number(c.fid), hash: target.nativePostId };
  const item = { fid, hash: target.nativeId };
  await getCast(c, root);
  const row = await getCast(c, item);
  if (!sameCast(row.body.parentCastId, root)) throw new FarcasterError(404);
  return item;
}

export class FarcasterProvider implements SocialActivityProvider {
  readonly platform = "farcaster";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    try {
      const c = credentials(account);
      const root = await getCast(c, { fid: Number(c.fid), hash: post.nativePostId });
      const { canLike } = await activeSigner(c);
      const result = await messages(
        c,
        "castsByParent",
        { fid: c.fid, hash: root.hash },
        pageLimit(options.limit),
        options.cursor,
      );
      const data: SocialComment[] = result.items.map((row) => {
        const reply = parseCast(row);
        if (!sameCast(reply.body.parentCastId, root) || reply.hash === root.hash) throw new FarcasterError(502);
        return {
          nativeId: reply.hash,
          nativePostId: root.hash,
          parentNativeId: root.hash,
          nativeUrl: link(reply.hash),
          body: displayText(reply),
          author: { id: String(reply.fid), name: "FID " + String(reply.fid) },
          kind: "reply",
          createdAt: reply.createdAt,
          replyTarget: { fid: reply.fid },
          canReply: true,
          canLike,
        };
      });
      return { ok: true, data: page(data, result.next, "Direct replies to tracked casts.") };
    } catch (error) {
      return failed(error);
    }
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !validateFarcasterContent({ text }).isValid)
      return invalidRequest("Farcaster", "Enter up to 10,000 UTF-8 bytes.");
    try {
      const c = credentials(account);
      const parent = await verify(c, target);
      const hash = await publishCast(c, { text }, parent);
      return { ok: true, data: { nativeId: hash, nativeUrl: link(hash), createdAt: new Date().toISOString() } };
    } catch (error) {
      return failed(error);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (!target.canLike) return invalidRequest("Farcaster", "This signer cannot like replies.");
    try {
      const c = credentials(account);
      const ref = await verify(c, target);
      await reaction(c, ref, "like");
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return failed(error);
    }
  }
}
