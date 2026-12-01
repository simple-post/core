import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { LoginForm } from "@/components/login-form";
import { currentConnection } from "@/lib/partner/connection";
import { peerApp, peerName } from "@/lib/partner/identity";
import { pilot, readTicket } from "@/lib/partner/protocol";
import { sessionFor } from "@/lib/partner/session";

import { FinishConnection } from "./finish-connection";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Connected apps",
  // Native form POSTs need their same-origin Origin header for the connection guard.
  referrer: "same-origin" as const,
  robots: { index: false, follow: false },
};

function Action({ action, label, ticket, id }: { action: string; label: string; ticket?: string; id?: string }) {
  return (
    <form method="post" action="/api/partner-link/manage">
      <input type="hidden" name="action" value={action} />
      {ticket && <input type="hidden" name="ticket" value={ticket} />}
      {id && <input type="hidden" name="id" value={id} />}
      <button className="rounded-md border px-4 py-2 font-medium" type="submit">
        {label}
      </button>
    </form>
  );
}
export default async function ConnectionPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; approval?: string; error?: string }>;
}) {
  const params = await searchParams;
  const query = new URLSearchParams();
  if (typeof params.invite === "string") query.set("invite", params.invite);
  if (typeof params.approval === "string") query.set("approval", params.approval);
  const session = await sessionFor(new Headers(await headers()));
  if (!session) {
    const returnPath = "/partner-connection" + (query.size > 0 ? "?" + query : "");
    return <LoginForm callbackURL={returnPath} />;
  }
  if (!pilot(session.user)) notFound();
  const row = await currentConnection(session.user.id);
  let verified;
  try {
    if (params.invite) verified = readTicket(params.invite, "invite", peerApp);
    else if (params.approval) verified = readTicket(params.approval, "approval", peerApp);
  } catch {
    // Invalid and expired handoffs have the same recovery path.
  }
  let detail;
  if ((params.invite || params.approval) && !verified)
    detail = (
      <p>
        This connection request expired.{" "}
        <a className="underline" href="/partner-connection">
          Start again
        </a>
      </p>
    );
  else if (params.invite && verified) {
    const invitation = verified;
    detail = (
      <>
        <p>
          Connect {peerName} account <strong>{invitation.initiator.email}</strong> with your SimplePost account{" "}
          <strong>{session.user.email}</strong>?
        </p>
        <p>
          Each app will receive a regular API key. SimplePost and your write-enabled SimplePost assistants can browse
          and copy your photos and videos. Simple Photo can use your SimplePost API, including creating, scheduling and
          publishing posts. The keys stay valid until revoked.
        </p>
        <Action action="approve" label="Approve connection" ticket={params.invite} />
      </>
    );
  } else if (params.approval && verified) {
    const approved = verified;
    detail = (
      <>
        <p>
          {peerName} account <strong>{approved.approver?.email}</strong> approved the connection to{" "}
          <strong>{session.user.email}</strong>.
        </p>
        <FinishConnection ticket={params.approval} />
      </>
    );
  } else if (row) {
    const active = row.phase === "active" && row.issuedKey && !row.issuedKey.revokedAt;
    detail = (
      <>
        <p>
          {active ? "Connected to" : row.phase === "active" ? "Key revoked for" : "Connection pending for"} {peerName}{" "}
          account <strong>{row.peerEmail}</strong>.
        </p>
        {["confirming", "revoking"].includes(row.phase) && (
          <Action action="retry" label="Retry synchronization" id={row.id} />
        )}
        <Action action="disconnect" label="Disconnect both apps" id={row.id} />
      </>
    );
  } else
    detail = (
      <>
        <p>
          Continue as <strong>{session.user.email}</strong>. You can review both accounts and the API access in{" "}
          {peerName}.
        </p>
        <Action action="start" label={"Connect " + peerName} />
      </>
    );
  return (
    <main className="mx-auto max-w-lg space-y-5 p-6">
      <h1 className="text-xl font-semibold">{peerName} connection</h1>
      {params.error && <p role="alert">{params.error.slice(0, 200)}</p>}
      {detail}
      <a className="block underline" href="/settings">
        Back to settings
      </a>
    </main>
  );
}
