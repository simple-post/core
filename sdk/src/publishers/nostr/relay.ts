import { randomUUID } from "node:crypto";
import dns from "node:dns";
import { Agent } from "node:https";

import ipaddr from "ipaddr.js";
import WebSocket from "ws";

import { verifiedEvent, type Event, type Filter } from "./protocol";

import { publicInstanceOrigin } from "../../utils/public-instance";

import type { LookupFunction } from "node:net";

export const WINDOW = 100;
export class RelayFailure extends Error {
  constructor(public readonly outcome: "unavailable" | "uncertain" | "rejected" | "missing" = "unavailable") {
    super("Nostr relay request failed.");
  }
}

export function relayUrls(values: unknown): string[] {
  if (!Array.isArray(values) || values.length === 0 || values.length > 3) throw new RelayFailure();
  const normalized = values.map((value) => {
    if (
      typeof value !== "string" ||
      value.length > 512 ||
      !/^wss:\/\/[^\s\\?#@]+$/iu.test(value) ||
      /nsec1/iu.test(value) ||
      !URL.canParse(value)
    )
      throw new RelayFailure();
    const url = new URL(value);
    publicInstanceOrigin("https://" + url.host, "Nostr");
    if (url.protocol !== "wss:" || url.username || url.password || url.port || url.search || url.hash)
      throw new RelayFailure();
    return url.href;
  });
  return [...new Set(normalized)];
}

// This is the socket's actual DNS lookup, not a separate preflight. Pass only
// the checked results to TLS. Do not follow redirects, proxy or reuse sockets.
export const relayLookup: LookupFunction = (host, options, callback) => {
  dns.lookup(host, { all: true }, (error, addresses) => {
    if (
      error ||
      addresses.length === 0 ||
      addresses.some(({ address }) => !ipaddr.isValid(address) || ipaddr.process(address).range() !== "unicast")
    ) {
      callback(new Error("Relay requires a public address."), "", 4);
      return;
    }
    const selected = addresses.find((a) => a.family === 4) ?? addresses[0];
    if (options.all) callback(null, addresses);
    else callback(null, selected.address, selected.family);
  });
};

export function openRelay(url: string) {
  const agent = new Agent({ lookup: relayLookup, keepAlive: false });
  const socket = new WebSocket(url, {
    agent,
    followRedirects: false,
    rejectUnauthorized: true,
    handshakeTimeout: 5000,
    perMessageDeflate: false,
    maxPayload: 128 * 1024,
    maxFragments: 128,
    autoPong: false,
  });
  return { agent, socket };
}

type Operation = { filter: Filter } | { event: Event };
type RelayResult = { events: Event[]; truncated: boolean };
function exchange(url: string, operation: Operation, signal?: AbortSignal): Promise<RelayResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new RelayFailure());
    const { agent, socket } = openRelay(url);
    const subscription = randomUUID().replaceAll("-", "");
    const events = new Map<string, Event>();
    let done = false,
      sent = false,
      frames = 0,
      bytes = 0;
    const fail = () => finish(sent ? "uncertain" : "unavailable");
    const timer = setTimeout(fail, 9000);
    function finish(failure?: "unavailable" | "uncertain" | "rejected") {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", fail);
      if (failure) reject(new RelayFailure(failure));
      else
        resolve({
          events: [...events.values()],
          truncated: "filter" in operation && events.size >= operation.filter.limit,
        });
      // One operation per connection. Termination also closes the subscription.
      socket.terminate();
      agent.destroy();
    }
    signal?.addEventListener("abort", fail, { once: true });
    socket.on("error", fail);
    socket.on("close", fail);
    socket.on("open", () => {
      if (done) return;
      sent = "event" in operation;
      const frame = "event" in operation ? ["EVENT", operation.event] : ["REQ", subscription, operation.filter];
      socket.send(JSON.stringify(frame), (error) => {
        if (error) fail();
      });
    });
    socket.on("message", (payload, binary) => {
      if (done) return;
      if (binary || !Buffer.isBuffer(payload) || ++frames > WINDOW + 16 || (bytes += payload.length) > 3 * 1024 * 1024)
        return fail();
      let msg: unknown;
      try {
        msg = JSON.parse(payload.toString("utf8"));
      } catch {
        return fail();
      }
      if (!Array.isArray(msg)) return fail();
      // Never respond to AUTH or accept an OK for any other event.
      if ("event" in operation) {
        if (sent && msg[0] === "OK" && msg[1] === operation.event.id && typeof msg[2] === "boolean") {
          finish(msg[2] ? undefined : "rejected");
        }
        return;
      }
      if (msg[1] !== subscription) return;
      if (msg[0] === "CLOSED") return fail();
      if (msg[0] === "EOSE") return finish();
      if (msg[0] !== "EVENT") return;
      const event = verifiedEvent(msg[2], operation.filter);
      if (event) events.set(event.id, event);
      if (events.size >= operation.filter.limit) finish();
    });
  });
}

export async function publish(relays: string[], event: Event) {
  const results = await Promise.allSettled(relayUrls(relays).map((url) => exchange(url, { event })));
  const accepted = results.filter((item) => item.status === "fulfilled").length;
  if (accepted) return accepted;
  if (
    results.some(
      (item) =>
        item.status === "rejected" && item.reason instanceof RelayFailure && item.reason.outcome === "uncertain",
    )
  )
    throw new RelayFailure("uncertain");
  if (
    results.every(
      (item) => item.status === "rejected" && item.reason instanceof RelayFailure && item.reason.outcome === "rejected",
    )
  )
    throw new RelayFailure("rejected");
  throw new RelayFailure();
}

export async function query(relays: string[], filter: Filter, signal?: AbortSignal) {
  if (!Number.isInteger(filter.limit) || filter.limit < 1 || filter.limit > WINDOW) throw new RelayFailure();
  const results = await Promise.allSettled(relayUrls(relays).map((url) => exchange(url, { filter }, signal)));
  signal?.throwIfAborted();
  const events = new Map<string, Event>();
  let complete = 0,
    truncated = false;
  for (const result of results) {
    if (result.status === "rejected") continue;
    complete++;
    truncated ||= result.value.truncated;
    for (const event of result.value.events) events.set(event.id, event);
  }
  if (!complete) throw new RelayFailure();
  return {
    events: [...events.values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id)),
    complete,
    truncated,
  };
}
