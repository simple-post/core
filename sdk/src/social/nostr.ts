import { failure, invalidRequest, page, pageLimit, string, uncertainWrite } from "./shared";

import { connection, conversation, loadNotes } from "../publishers/nostr/client";
import { isId, npub, reactsTo, references, replyTags } from "../publishers/nostr/protocol";
import { publish, query, RelayFailure, WINDOW } from "../publishers/nostr/relay";
import { signNote } from "../publishers/nostr/signer";
import { hasSecret } from "../publishers/nostr/validation";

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
} from "../types/social";

function identity(account: SocialActivityAccount) {
  const metadata = account.credentials;
  if (!Array.isArray(metadata?.relays)) throw new RelayFailure();
  const result = connection({
    accessToken: account.accessToken,
    relays: metadata.relays,
    publicKey: string(metadata.publicKey),
  });
  if (isId(account.platformAccountId) && account.platformAccountId !== result.publicKey)
    throw new RelayFailure("missing");
  return result;
}

function rejected(error: unknown): SocialActivityResult<never> {
  if (error instanceof RelayFailure) {
    if (error.outcome === "uncertain") return uncertainWrite("Nostr");
    if (error.outcome === "rejected")
      return failure("Nostr", "permission_required", "the selected relays declined this action.");
    if (error.outcome === "missing")
      return failure("Nostr", "not_found", "the verified note or discussion is no longer available.");
  }
  return failure("Nostr", "transient", "could not verify the signer or relay response.");
}

async function resolve(account: SocialActivityAccount, target: SocialComment) {
  const signer = identity(account);
  if (!isId(target.nativeId) || !isId(target.nativePostId) || target.nativeId === target.nativePostId)
    throw new RelayFailure("missing");
  const [post, parent] = await loadNotes(signer.relays, [target.nativePostId, target.nativeId]);
  const refs = references(parent);
  const rootId = references(post)?.root ?? post.id;
  if (
    post.pubkey !== signer.publicKey ||
    !refs ||
    refs.root !== rootId ||
    (post.id !== rootId && refs.parent !== post.id)
  )
    throw new RelayFailure("missing");
  const [root] = post.id === rootId ? [post] : await loadNotes(signer.relays, [rootId]);
  if (root.pubkey !== signer.publicKey) throw new RelayFailure("missing");
  return { signer, parent, root };
}

export class NostrProvider implements SocialActivityProvider {
  readonly platform = "nostr";
  getCapabilities(): ReadonlySet<SocialActivityCapability> {
    return new Set(["comments", "replies", "likes"]);
  }
  async listPostComments(
    account: SocialActivityAccount,
    post: SocialActivityPostTarget,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<SocialActivityResult<SocialActivityPage<SocialComment>>> {
    const id = post.nativePostId;
    const cursor = options.cursor?.match(/^(\d{1,12}):([a-f0-9]{64})$/u);
    if (!isId(id) || (options.cursor !== undefined && !cursor))
      return invalidRequest("Nostr", "invalid note or page cursor.");
    try {
      const signer = identity(account);
      const { replies, complete } = await conversation(signer, id);
      const items = cursor
        ? replies.filter(
            (e) => e.created_at < Number(cursor[1]) || (e.created_at === Number(cursor[1]) && e.id > cursor[2]),
          )
        : replies;
      const slice = items.slice(0, pageLimit(options.limit));
      const last = slice.at(-1);
      const comments: SocialComment[] = slice.map((note) => {
        const parent = references(note)?.parent;
        return {
          nativeId: note.id,
          nativePostId: id,
          body: note.content,
          parentNativeId: parent,
          kind: parent === id ? "comment" : "reply",
          canReply: true,
          canLike: true,
          author: { id: note.pubkey, username: npub(note.pubkey) },
          createdAt: new Date(note.created_at * 1000).toISOString(),
        };
      });
      return {
        ok: true,
        data: page(
          comments,
          last && items.length > slice.length ? `${last.created_at}:${last.id}` : undefined,
          `Verified public replies from ${complete} of ${signer.relays.length} relays. Each query covers at most ${WINDOW} recent events per relay.`,
        ),
      };
    } catch (error) {
      return rejected(error);
    }
  }
  async replyToComment({ account, target, text }: SocialReplyRequest): Promise<SocialActivityResult<SocialReply>> {
    if (!target.canReply || !text.trim() || text.length > 10_000 || hasSecret(text))
      return invalidRequest("Nostr", "enter a public reply of up to 10,000 characters.");
    try {
      const { signer, parent, root } = await resolve(account, target);
      const event = await signNote(account.accessToken, 1, text.trim(), replyTags(root, parent));
      if (event.pubkey !== signer.publicKey) throw new RelayFailure();
      await publish(signer.relays, event);
      return { ok: true, data: { nativeId: event.id, createdAt: new Date(event.created_at * 1000).toISOString() } };
    } catch (error) {
      return rejected(error);
    }
  }
  async likeItem({ account, target }: SocialLikeRequest): Promise<SocialActivityResult<SocialLike>> {
    if (!target.canLike) return invalidRequest("Nostr", "choose a verified reply.");
    try {
      const { signer, parent } = await resolve(account, target);
      const prior = await query(signer.relays, {
        kinds: [7],
        authors: [signer.publicKey],
        "#e": [parent.id],
        limit: 10,
      });
      if (!prior.events.some((event) => reactsTo(event, parent.id))) {
        const reaction = await signNote(account.accessToken, 7, "+", [
          ["e", parent.id],
          ["p", parent.pubkey],
          ["k", "1"],
        ]);
        if (reaction.pubkey !== signer.publicKey) throw new RelayFailure();
        await publish(signer.relays, reaction);
      }
      return { ok: true, data: { liked: true } };
    } catch (error) {
      return rejected(error);
    }
  }
}
