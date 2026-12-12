import { EventEmitter } from "node:events";

import { schnorr } from "@noble/curves/secp256k1";
import { nip44, finalizeEvent } from "nostr-tools";
import WebSocket from "ws";

import { connectNostrSigner } from "../src";
import { hex, verifiedEvent } from "../src/publishers/nostr/protocol";
import { signNote, signerPublicKey } from "../src/publishers/nostr/signer";

jest.mock("ws", () => jest.fn());
const remote = schnorr.utils.randomSecretKey();
const user = schnorr.utils.randomSecretKey();
const signer = hex(schnorr.getPublicKey(remote));
const author = hex(schnorr.getPublicKey(user));
const uri = "bunker://" + signer + "?relay=wss://relay.example&secret=one-use-password";
const requests: string[][] = [];
let mode: "valid" | "tamper" | "identity" | "deny" = "valid";

beforeEach(() => {
  mode = "valid";
  requests.length = 0;
  jest
    .mocked(WebSocket)
    .mockReset()
    .mockImplementation((() => {
      // eslint-disable-next-line unicorn/prefer-event-target -- Match ws event semantics.
      const socket = new EventEmitter();
      let subscription: string;
      const send = (raw: string) => {
        const [op, data] = JSON.parse(raw);
        if (op === "REQ") {
          subscription = data;
          return;
        }
        const req = verifiedEvent(data, { kinds: [24_133], limit: 1 });
        if (!req) throw new Error("Missing signed envelope");
        const shared = nip44.v2.utils.getConversationKey(remote, req.pubkey);
        const { id, method, params } = JSON.parse(nip44.v2.decrypt(req.content, shared));
        requests.push([method, ...params]);
        let result = "ack";
        if (method === "get_public_key") result = author;
        if (method === "sign_event") {
          const draft = JSON.parse(params[0]);
          if (mode === "tamper") draft.content = "substituted";
          result = JSON.stringify(finalizeEvent(draft, mode === "identity" ? remote : user));
        }
        function answer(response: unknown, recipient: string) {
          const reply = finalizeEvent(
            {
              kind: 24_133,
              tags: [["p", recipient]],
              created_at: Math.floor(Date.now() / 1000),
              content: nip44.v2.encrypt(JSON.stringify(response), shared),
            },
            remote,
          );
          socket.emit("message", Buffer.from(JSON.stringify(["EVENT", subscription, reply])), false);
        }
        answer({ id: "unrelated", error: "ignore" }, req.pubkey);
        answer({ id, error: "wrong recipient" }, signer);
        answer(mode === "deny" ? { id, error: uri } : { id, result }, req.pubkey);
      };
      Object.assign(socket, { send, terminate: jest.fn() });
      queueMicrotask(() => socket.emit("open"));
      return socket;
    }) as unknown as (...args: ConstructorParameters<typeof WebSocket>) => WebSocket);
});
it("requests only public events, discards the pairing link and pins the user's identity", async () => {
  const token = await connectNostrSigner(uri);
  expect(signerPublicKey(token)).toBe(author);
  expect(Buffer.from(token.slice(6), "base64url").toString()).not.toContain("one-use-password");
  expect(requests[0].slice(0, 4)).toEqual(["connect", signer, "one-use-password", "sign_event:1,sign_event:7"]);
  expect(requests[1]).toEqual(["get_public_key"]);
  const note = await signNote(token, 1, "Hello", []);
  expect(note).toMatchObject({ kind: 1, content: "Hello", pubkey: author });
  expect(await signNote(token, 7, "+", [["e", note.id]])).toMatchObject({ kind: 7, pubkey: author });
  await expect(signNote(token, 1, uri, [])).rejects.toThrow();
  await expect(signNote(token, 1, token, [])).rejects.toThrow();
  expect(requests).toHaveLength(4);
});
it.each(["tamper", "identity"] as const)(
  "rejects a valid signature over a different draft or identity (%s)",
  async (variant) => {
    const token = await connectNostrSigner(uri);
    mode = variant;
    await expect(signNote(token, 1, "Hello", [])).rejects.toThrow();
  },
);
it("redacts refusal messages and blocks unsafe signer relays before pairing", async () => {
  await expect(connectNostrSigner(uri.replace("relay.example", "127.0.0.1"))).rejects.toThrow("Check the Nostr signer");
  expect(WebSocket).not.toHaveBeenCalled();
  mode = "deny";
  await expect(connectNostrSigner(uri)).rejects.toThrow(/^Check the Nostr signer link, relays and approval\.$/u);
  expect(requests).toHaveLength(1);
});
