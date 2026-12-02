import { ArrowLeftRight, Images, Send } from "lucide-react";

import { ConnectionDialog } from "@/components/partner-connection-dialog";
import { Button } from "@/components/ui/button";
import { getUiCopy } from "@/lib/i18n/request-copy";
import { peerApp } from "@/lib/partner/identity";
import { readTicket } from "@/lib/partner/protocol";

import { FinishConnection } from "./finish-connection";

export type ConnectionParams = { partner?: string; invite?: string; approval?: string; error?: string };
type Connection = { id: string; phase: string; peerEmail: string; issuedKey: { revokedAt: Date | null } | null };
export async function ConnectionPrompt({
  params,
  email,
  row,
}: {
  params: ConnectionParams;
  email: string;
  row: Connection | null;
}) {
  const { copy } = await getUiCopy();
  let ticket;
  try {
    if (params.invite) ticket = readTicket(params.invite, "invite", peerApp);
    else if (params.approval) ticket = readTicket(params.approval, "approval", peerApp);
  } catch {
    /* Expired and invalid requests share a recovery path. */
  }
  const expired = !!(params.invite || params.approval) && !ticket;
  const connected = row?.phase === "active" && !!row.issuedKey && !row.issuedKey.revokedAt;
  const peerEmail = ticket ? (params.invite ? ticket.initiator.email : ticket.approver?.email) : row?.peerEmail;
  const title = expired
    ? copy("Connection request expired")
    : params.invite
      ? copy("Approve connection")
      : params.approval
        ? copy("Finishing connection")
        : connected
          ? copy("Connected to Simple Photo")
          : row
            ? copy("Manage connection")
            : copy("Connect Simple Photo");
  const description = expired
    ? copy("Start again to review the two accounts.")
    : params.approval
      ? copy("Saving the connection in both apps.")
      : connected
        ? copy("These accounts can share media and posts until you disconnect.")
        : row
          ? copy("Finish synchronizing or disconnect these accounts.")
          : copy("Choose photos and videos from Simple Photo and publish them with SimplePost.");
  return (
    <ConnectionDialog
      title={title}
      description={description}
      actions={
        expired ? (
          <Action action="start" label={copy("Start again")} />
        ) : params.invite ? (
          <Action action="approve" label={copy("Approve connection")} ticket={params.invite} />
        ) : params.approval ? (
          <FinishConnection ticket={params.approval} />
        ) : row ? (
          <>
            {["confirming", "revoking"].includes(row.phase) && (
              <Action action="retry" id={row.id} label={copy("Retry synchronization")} />
            )}
            <Action action="disconnect" id={row.id} label={copy("Disconnect both apps")} />
          </>
        ) : (
          <Action action="start" label={copy("Connect Simple Photo")} />
        )
      }>
      {params.error && (
        <p role="alert" className="text-sm text-destructive">
          {params.error.slice(0, 200)}
        </p>
      )}
      {!expired && (
        <div className="rounded-lg border bg-muted/30 px-4 py-3 text-sm">
          <div className="flex items-center gap-3">
            <Send aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="font-medium">SimplePost</p>
              <p className="break-all text-muted-foreground">{email}</p>
            </div>
          </div>
          <div className="my-2 flex items-center gap-2 text-muted-foreground">
            <ArrowLeftRight aria-hidden="true" className="size-3.5" />
            <span className="h-px flex-1 bg-border" />
          </div>
          <div className="flex items-center gap-3">
            <Images aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="font-medium">Simple Photo</p>
              <p className="break-all text-muted-foreground">
                {peerEmail || copy("Review your account in Simple Photo")}
              </p>
            </div>
          </div>
        </div>
      )}
      {!expired && !params.approval && !row && (
        <p className="text-sm text-muted-foreground">
          {copy(
            "Each app gets a regular API key. SimplePost and its write-enabled assistants can read and copy your media. Simple Photo can create, schedule, and publish posts. Disconnect in either app to revoke both keys.",
          )}
        </p>
      )}
    </ConnectionDialog>
  );
}
function Action({ action, label, ticket, id }: { action: string; label: string; ticket?: string; id?: string }) {
  return (
    <form method="post" action="/api/partner-link/manage">
      <input type="hidden" name="action" value={action} />
      {ticket && <input type="hidden" name="ticket" value={ticket} />}
      {id && <input type="hidden" name="id" value={id} />}
      <Button type="submit" className="w-full" variant={action === "disconnect" ? "destructive" : "default"}>
        {label}
      </Button>
    </form>
  );
}
