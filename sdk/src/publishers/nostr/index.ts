import { connection, conversation, loadNotes } from "./client";
import { isId, noteUri, reactsTo, references, replyTags, signSocialEvent } from "./protocol";
import { publish, query, RelayFailure, WINDOW } from "./relay";
import { NOSTR_VALIDATION_RULES, noteText, validateNostrContent } from "./validation";

import { PostError, PostErrorType, type PostResult } from "../../types";
import { postAnalyticsResult } from "../../utils/analytics";
import { permanentLink } from "../../utils/permanent-media-link";
import { Publisher } from "../base";

import type { AccountAnalytics, AnalyticsTarget } from "../../analytics";
import type { Content, PostOptionsWithCredentials } from "../../types/post";
import type { ValidationIssue } from "../../types/validation";

export class NostrPublisher extends Publisher {
  static readonly mediaRequirement = "either" as const;
  static getValidationRules() {
    return NOSTR_VALIDATION_RULES;
  }
  static validate = validateNostrContent;
  private readonly account: ReturnType<typeof connection>;
  readonly #signer: string;
  constructor(options?: PostOptionsWithCredentials) {
    const { credentials, ...settings } = options?.nostr ?? {};
    // Keep the key out of enumerable fields, diagnostics and serialized publishers.
    super("Nostr", { common: options?.common, nostr: settings }, "nostr");
    if (!credentials)
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Provide your dedicated Nostr social key and relays.");
    this.#signer = credentials.accessToken;
    try {
      this.account = connection(credentials);
    } catch {
      throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Check your Nostr social key and relay list.");
    }
  }

  async validateReadiness(): Promise<ValidationIssue[]> {
    try {
      await query(this.account.relays, { authors: [this.account.publicKey], kinds: [0], limit: 1 });
      return [];
    } catch {
      return [
        {
          platform: "nostr",
          field: "account",
          severity: "error",
          code: "account_readiness_unverified",
          message: "None of the configured Nostr relays answered a public read.",
        },
      ];
    }
  }

  protected async postContent(content: Content, options?: PostOptionsWithCredentials): Promise<PostResult> {
    const settings = options?.nostr;
    const validation = validateNostrContent(content, settings);
    if (!validation.isValid)
      throw new PostError(PostErrorType.INVALID_CONTENT, validation.errors[0].message, validation.errors);
    try {
      const tags: string[][] = [];
      if (settings?.replyToId) {
        const [parent] = await loadNotes(this.account.relays, [settings.replyToId]);
        if (parent.pubkey !== this.account.publicKey) throw new RelayFailure("missing");
        const origin = references(parent)?.root;
        const [root] = origin ? await loadNotes(this.account.relays, [origin]) : [parent];
        if (root.pubkey !== this.account.publicKey) throw new RelayFailure("missing");
        tags.push(...replyTags(root, parent));
      }
      for (const media of content.media ?? []) {
        const tag = ["imeta", "url " + permanentLink(media)];
        const description = media.type === "image" ? media.caption : media.description;
        if (media.contentType) tag.push("m " + media.contentType);
        if (description) tag.push("alt " + description);
        tags.push(tag);
      }
      const note = signSocialEvent(this.#signer, 1, noteText(content), tags);
      if (note.pubkey !== this.account.publicKey) throw new RelayFailure();
      const accepted = await publish(this.account.relays, note);
      return {
        id: note.id,
        error: PostErrorType.NO_ERROR,
        extraData: {
          platformData: {
            nostrUri: noteUri(note.id),
            acceptedRelays: accepted,
            configuredRelays: this.account.relays.length,
          },
        },
      };
    } catch (error) {
      if (error instanceof RelayFailure) {
        if (error.outcome === "uncertain")
          throw new PostError(
            PostErrorType.API_ERROR,
            "No relay confirmed the Nostr note. Check your profile before retrying.",
          );
        if (error.outcome === "rejected")
          throw new PostError(PostErrorType.PUBLISH_REJECTED, "The selected Nostr relays declined this note.");
      }
      throw new PostError(
        PostErrorType.PREPARATION_ERROR,
        "Could not verify the Nostr thread, signer or relay connection.",
      );
    }
  }

  protected async fetchPostAnalytics(
    [{ postId }]: AnalyticsTarget[],
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ) {
    try {
      const { events, replies, complete, truncated } = await conversation(this.account, postId, signal);
      const likes = new Set(events.filter((e) => reactsTo(e, postId)).map((e) => e.pubkey)).size;
      const shares = new Set(
        events.filter((e) => e.kind === 6 && e.tags.find((tag) => tag[0] === "e")?.[1] === postId).map((e) => e.pubkey),
      ).size;
      return [
        postAnalyticsResult("nostr", postId, "ok", {
          metrics: { likes, comments: replies.length, shares },
          platformMetrics: {
            respondingRelays: complete,
            configuredRelays: this.account.relays.length,
            windowLimited: Number(truncated),
          },
          message: "Observed public activity on responding relays. Counts may be incomplete.",
        }),
      ];
    } catch (error) {
      if (error instanceof RelayFailure && error.outcome === "missing")
        return [postAnalyticsResult("nostr", postId, "not_found")];
      throw error;
    }
  }

  protected async fetchAccountAnalytics(
    _options?: PostOptionsWithCredentials,
    signal?: AbortSignal,
  ): Promise<AccountAnalytics> {
    const authors = [this.account.publicKey];
    const notes = await query(this.account.relays, { authors, kinds: [1], limit: WINDOW }, signal);
    const contacts = await query(this.account.relays, { authors, kinds: [3], limit: 1 }, signal).catch(() => {});
    signal?.throwIfAborted();
    const latest = contacts?.events[0];
    const following = latest
      ? new Set(latest.tags.filter((tag) => tag[0] === "p" && isId(tag[1])).map((tag) => tag[1])).size
      : undefined;
    return {
      platform: "nostr",
      status: "ok",
      fetchedAt: new Date().toISOString(),
      metrics: {
        ...(following !== undefined && { following }),
        ...(!notes.truncated && notes.complete === this.account.relays.length && { posts: notes.events.length }),
      },
      platformMetrics: {
        observedNotes: notes.events.length,
        respondingRelays: notes.complete,
        configuredRelays: this.account.relays.length,
      },
      message: "Notes and contact lists reflect only the selected relays. Larger note histories are sampled.",
    };
  }
}
