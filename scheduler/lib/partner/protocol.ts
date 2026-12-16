import { hostedConfig } from "../../hosted-config/runtime";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import { z } from "zod";

import { localApp, peerApp, defaultPeerOrigin } from "./identity";

export class LinkError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
const pilotDigest = "3d9d82478f4488975088e1a0ac1cc091b8ddb955fc407fe7c2c887c5c9d3c988";
export function pilot(user?: { email: string; emailVerified: boolean } | null) {
  return (
    !!user?.emailVerified &&
    (hostedConfig.PARTNER_LINK_SECRET?.length ?? 0) >= 32 &&
    createHash("sha256").update(user.email.trim().toLowerCase()).digest("hex") === pilotDigest
  );
}
export function peerOrigin() {
  const url = new URL(process.env.PARTNER_APP_ORIGIN || defaultPeerOrigin);
  if (
    url.username ||
    url.password ||
    url.origin !== url.href.replace(/\/$/, "") ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  ) {
    throw new Error("Invalid partner origin");
  }
  return url.origin;
}
function secret(label: string) {
  const value = hostedConfig.PARTNER_LINK_SECRET;
  if (!value || value.length < 32) throw new LinkError("Connection unavailable.", 404);
  return createHmac("sha256", value)
    .update("partner-link/v1/" + label)
    .digest();
}
export const rpcCredential = (issuer: string) => secret("rpc/" + issuer).toString("base64url");
export function acceptsPeer(header: string | null) {
  const expected = Buffer.from("Bearer " + rpcCredential(peerApp));
  const actual = Buffer.from(header ?? "");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}
const account = z.object({ id: z.string().min(1), email: z.string().email() });
const ticket = z.object({
  id: z.string().uuid(),
  issuer: z.string(),
  kind: z.enum(["invite", "approval"]),
  initiator: account,
  approver: account.optional(),
  binding: z.string(),
  expires: z.number().int(),
});
export type Ticket = z.infer<typeof ticket>;
export function issueTicket(value: Ticket) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret("browser"), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}
export function readTicket(raw: string, kind: Ticket["kind"], issuer: string) {
  try {
    if (raw.length > 4096) throw new Error("Invalid ticket");
    const bytes = Buffer.from(raw, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", secret("browser"), bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const value = ticket.parse(
      JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()),
    );
    if (
      value.kind !== kind ||
      value.issuer !== issuer ||
      Date.now() >= value.expires ||
      (kind === "approval" && !value.approver)
    )
      throw new Error("Invalid ticket");
    return value;
  } catch {
    throw new LinkError("This connection request expired or is invalid. Start again.");
  }
}
export function sessionBinding(sessionId: string) {
  return createHmac("sha256", secret("session/" + localApp))
    .update(sessionId)
    .digest("base64url");
}
export function invite(user: { id: string; email: string }, sessionId: string) {
  return issueTicket({
    id: randomUUID(),
    issuer: localApp,
    kind: "invite",
    initiator: { id: user.id, email: user.email },
    binding: sessionBinding(sessionId),
    expires: Date.now() + 10 * 60_000,
  });
}
export function approve(raw: string, user: { id: string; email: string }) {
  const request = readTicket(raw, "invite", peerApp);
  return issueTicket({ ...request, kind: "approval", issuer: localApp, approver: { id: user.id, email: user.email } });
}
export async function peerRequest(path: string, options: NonNullable<Parameters<typeof fetch>[1]>) {
  return fetch(peerOrigin() + path, {
    ...options,
    cache: "no-store",
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(30_000),
  });
}
export async function rpc(body: Record<string, unknown>) {
  const response = await peerRequest("/api/partner-link/peer", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + rpcCredential(localApp) },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new LinkError(
      response.status === 409
        ? "The other account already has a connection. Open its connection settings."
        : "The other app could not complete this request. Try again.",
      response.status === 409 ? 409 : 503,
    );
  return response.json();
}
