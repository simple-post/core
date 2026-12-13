import { randomUUID } from "node:crypto";

import { localApp, peerApp } from "@/lib/partner/identity";
import {
  acceptsPeer,
  invite,
  readTicket,
  issueTicket,
  pilot,
  rpcCredential,
  sessionBinding,
} from "@/lib/partner/protocol";

describe("partner authorization", () => {
  const original = process.env.PARTNER_LINK_SECRET;
  beforeEach(() => {
    process.env.PARTNER_LINK_SECRET = "test-only-secret-for-two-local-apps-12345";
  });
  afterAll(() => {
    if (original === undefined) delete process.env.PARTNER_LINK_SECRET;
    else process.env.PARTNER_LINK_SECRET = original;
  });
  it("binds the handoff to its issuer, purpose, original browser session and expiry", () => {
    const user = { id: randomUUID(), email: "person@example.test" };
    const raw = invite(user, "first-session");
    const ticket = readTicket(raw, "invite", localApp);
    expect(ticket.initiator).toEqual(user);
    expect(ticket.binding).not.toEqual(sessionBinding("other-session"));
    expect(raw).not.toContain(user.email);
    expect(() => readTicket(raw, "invite", peerApp)).toThrow();
    expect(() => readTicket(raw, "approval", localApp)).toThrow();
    expect(() => readTicket(issueTicket({ ...ticket, expires: Date.now() - 1 }), "invite", localApp)).toThrow();
    expect(() => readTicket("X" + raw.slice(2), "invite", localApp)).toThrow();
  });
  it("restricts the pilot and authenticates only the peer on the control endpoint", () => {
    expect(pilot({ email: "outside@example.test", emailVerified: true })).toBe(false);
    expect(acceptsPeer(null)).toBe(false);
    expect(acceptsPeer("Bearer " + rpcCredential(localApp))).toBe(false);
    expect(acceptsPeer("Bearer " + rpcCredential(peerApp))).toBe(true);
  });
});
