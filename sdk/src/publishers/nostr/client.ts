import { isId, npub, references, type Event } from "./protocol";
import { query, relayUrls, RelayFailure, WINDOW } from "./relay";
import { signerPublicKey } from "./signer";

import type { NostrOptionsWithCredentials } from "../../types/post";

export type NostrCredentials = NostrOptionsWithCredentials["credentials"];

export function connection(input: NostrCredentials) {
  const key = signerPublicKey(input.accessToken);
  if (input.publicKey !== undefined && key !== input.publicKey) throw new RelayFailure();
  return { publicKey: key, relays: relayUrls(input.relays) };
}

export async function verifyNostrConnection(credentials: NostrCredentials) {
  const metadata = connection(credentials);
  // A read-only subscription verifies reachability without publishing a probe or exposing the key.
  await query(metadata.relays, { authors: [metadata.publicKey], kinds: [0], limit: 1 });
  const username = npub(metadata.publicKey);
  return { id: metadata.publicKey, username, displayName: username.slice(0, 14) + "…" + username.slice(-8), metadata };
}

export async function loadNotes(relays: string[], ids: string[], signal?: AbortSignal): Promise<Event[]> {
  if (ids.length === 0 || ids.length > 2 || !ids.every((id) => isId(id))) throw new RelayFailure("missing");
  const { events, complete } = await query(relays, { ids, kinds: [1], limit: ids.length }, signal);
  return ids.map((id) => {
    const note = events.find((event) => event.id === id);
    // A disconnected relay may hold the only copy of a partially accepted note.
    if (!note && complete < relays.length) throw new RelayFailure();
    if (!note || note.tags.some((tag) => tag[0] === "-")) throw new RelayFailure("missing");
    return note;
  });
}

export async function conversation(account: ReturnType<typeof connection>, id: string, signal?: AbortSignal) {
  const [note] = await loadNotes(account.relays, [id], signal);
  if (note.pubkey !== account.publicKey) throw new RelayFailure("missing");
  const result = await query(account.relays, { kinds: [1, 5, 6, 7], "#e": [id], limit: WINDOW }, signal);
  if (result.events.some((event) => event.kind === 5 && event.pubkey === note.pubkey))
    throw new RelayFailure("missing");
  const rootId = references(note)?.root ?? id;
  const replies = result.events.filter((event) => {
    if (event.kind !== 1 || event.tags.some((tag) => tag[0] === "-")) return false;
    const refs = references(event);
    return refs && refs.root === rootId && (rootId === id || refs.parent === id);
  });
  return { ...result, replies };
}
