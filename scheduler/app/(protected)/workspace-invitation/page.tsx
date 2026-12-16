"use client";

import { useState } from "react";

import { useRouter, useSearchParams } from "next/navigation";

import { Navbar } from "@/components/navbar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useWorkspaceIndex, workspaceHref } from "@/components/workspaces/switcher";
import { json, request } from "@/components/workspaces/types";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function WorkspaceInvitationPage() {
  const { copy } = useUiCopy();
  const { data, pending, refresh } = useWorkspaceIndex();
  const search = useSearchParams();
  const router = useRouter();
  const invite = data?.invites.find(
    (item) => item.id === search.get("invite") && item.workspaceId === search.get("team"),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function accept() {
    if (!invite || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ id: string }>(
        copy,
        "/api/v1/workspaces",
        json({
          action: "accept",
          workspaceId: invite.workspaceId,
          inviteId: invite.id,
        }),
      );
      await refresh();
      router.replace(workspaceHref("/", result.id));
    } catch (error) {
      setError(error instanceof Error ? error.message : copy("Could not accept the invitation."));
      setBusy(false);
    }
  }
  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-lg px-5 py-10">
        <Card className="gap-4 p-6">
          <h1 className="text-xl font-semibold">
            {invite ? copy("Join {{workspace}}", { workspace: invite.workspace.name }) : copy("Workspace invitation")}
          </h1>
          {pending ? (
            <p role="status">{copy("Loading invitation…")}</p>
          ) : invite ? (
            <>
              <p className="wrap-anywhere">
                {invite.inviterEmail && copy("Invited by {{email}}", { email: invite.inviterEmail })}
              </p>
              <p>
                {invite.role}
                {invite.approver && copy(" · Approver")}
              </p>
              <Button disabled={busy} onClick={() => void accept()}>
                {copy("Accept invitation")}
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {copy("This invitation is unavailable. Sign in with the invited email address and workspace access.")}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </Card>
      </main>
    </>
  );
}
