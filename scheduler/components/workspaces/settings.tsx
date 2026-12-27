"use client";

import { useState } from "react";

import { Mail, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { WorkspaceColor } from "@/lib/workspaces/colors";
import { roles } from "@/lib/workspaces/roles";

import { WorkspaceGeneralFields, workspaceLogoInput } from "./appearance";
import { roleName } from "./role-name";

import type { Member, Run, Workspace } from "./types";
type Role = (typeof roles)[number];

export function TeamSettings({
  workspace: w,
  run,
  busy,
  actionError,
}: {
  workspace: Workspace;
  run: Run;
  busy: boolean;
  actionError: string;
}) {
  const { copy } = useUiCopy();
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState(false);
  const [removing, setRemoving] = useState<Member>();
  const [removeError, setRemoveError] = useState(false);
  const [dirty, setDirty] = useState(false);
  const adminCount = w.members.filter((member) => member.role === "Admin").length;
  const removingOwner = removing?.userId === w.creatorId;
  return (
    <div className="space-y-5">
      <Card id="general" className="scroll-mt-28 gap-5 px-5 sm:px-6 lg:scroll-mt-20">
        <h2 className="text-lg font-semibold tracking-tight">{copy("General")}</h2>
        <form
          onChange={() => setDirty(true)}
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            try {
              if (
                await run({
                  action: "settings",
                  name: String(data.get("name")),
                  icon: w.icon,
                  color: data.get("color") as WorkspaceColor,
                  description: String(data.get("description")),
                  logo: await workspaceLogoInput(data, copy),
                })
              ) {
                setDirty(false);
                toast.success(copy("Workspace settings saved"));
              }
            } catch (error) {
              toast.error(error instanceof Error ? error.message : copy("Could not save workspace settings."));
            }
          }}>
          <WorkspaceGeneralFields name={w.name} color={w.color} logo={w.logo} description={w.description} />
          <div className="mt-5 flex justify-end border-t border-border pt-4">
            {dirty && (
              <p role="status" className="me-auto text-sm text-muted-foreground">
                {copy("Unsaved changes")}
              </p>
            )}
            <Button type="submit" size="sm" disabled={busy}>
              {copy("Save changes")}
            </Button>
          </div>
        </form>
      </Card>
      <Card id="members" className="scroll-mt-28 gap-4 px-5 sm:px-6 lg:scroll-mt-20">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold tracking-tight">{copy("Members")}</h2>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setInviteError(false);
              setInviting(true);
            }}>
            <UserPlus className="size-4" aria-hidden /> {copy("Invite member")}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          {copy("Only admins can manage members. Keep at least one admin.")}
        </p>
        {w.members.map((m) => (
          <div
            key={m.userId}
            className="grid grid-cols-1 items-center gap-3 border-b border-border pb-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0 wrap-anywhere">
              <span className="text-sm font-medium">{m.user.name || m.user.email}</span>
              {m.user.name && <small className="block text-xs text-muted-foreground">{m.user.email}</small>}
            </div>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_2.25rem] items-center gap-2 sm:grid-cols-[6rem_6.5rem_4.5rem]">
              <NativeSelect
                aria-label={copy("Role for {{member}}", { member: m.user.name || m.user.email })}
                disabled={m.userId === w.creatorId}
                value={m.role}
                onChange={(e) =>
                  void run({ action: "member", userId: m.userId, role: e.target.value as Role, approver: m.approver })
                }>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {roleName(copy, r)}
                  </option>
                ))}
              </NativeSelect>
              <Label className="min-h-9 shrink-0 px-1">
                <input
                  className="size-4 accent-primary"
                  type="checkbox"
                  checked={m.approver}
                  onChange={(e) =>
                    void run({ action: "member", userId: m.userId, role: m.role as Role, approver: e.target.checked })
                  }
                />
                {copy("Approver")}
              </Label>
              <Button
                variant="ghost"
                size="icon"
                type="button"
                className="size-9 justify-self-end text-destructive sm:size-8"
                disabled={m.role === "Admin" && adminCount < 2}
                title={m.role === "Admin" && adminCount < 2 ? copy("Add another admin first") : copy("Remove member")}
                aria-label={copy("Remove {{member}} from workspace", { member: m.user.name || m.user.email })}
                onClick={() => {
                  setRemoveError(false);
                  setRemoving(m);
                }}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        ))}
        {w.invites.map((invite) => (
          <div
            key={invite.id}
            className="grid items-center gap-3 border-b border-border pb-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <p className="text-sm font-medium wrap-anywhere">{invite.email}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {invite.role}
                {invite.approver ? copy(" · Approver") : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground">
                {copy("Invited")}
              </span>
              {!invite.emailSentAt && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void run({ action: "resendInvite", inviteId: invite.id })}>
                  <Mail className="size-3.5" aria-hidden /> {copy("Send email")}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 text-destructive"
                title={copy("Delete invitation")}
                aria-label={copy("Delete invitation for {{email}}", { email: invite.email })}
                onClick={() => void run({ action: "revoke", inviteId: invite.id })}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        ))}
        <Dialog
          open={Boolean(removing)}
          onOpenChange={(open) => {
            if (!open) setRemoving(undefined);
          }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {copy("Remove {{member}}?", { member: removing?.user.name || removing?.user.email || "" })}
              </DialogTitle>
              <DialogDescription>
                {removingOwner
                  ? copy("Another admin will take ownership of this workspace and manage its connected accounts.")
                  : copy("This member will lose access to the workspace.")}
              </DialogDescription>
            </DialogHeader>
            {removeError && (
              <p role="alert" className="text-sm text-destructive">
                {actionError || copy("Could not remove this member. Reload the workspace and try again.")}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {copy("Cancel")}
                </Button>
              </DialogClose>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  if (!removing || busy) return;
                  setRemoveError(false);
                  if (await run({ action: "remove", userId: removing.userId })) setRemoving(undefined);
                  else setRemoveError(true);
                }}>
                {copy("Remove member")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={inviting} onOpenChange={setInviting}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{copy("Invite member")}</DialogTitle>
              <DialogDescription>
                {copy("Send an email invitation to join {{workspace}}. It expires after seven days.", {
                  workspace: w.name,
                })}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={async (event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                setInviteError(false);
                if (
                  await run({
                    action: "invite",
                    email: String(form.get("email")),
                    role: form.get("role") as Role,
                    approver: form.has("approver"),
                  })
                )
                  setInviting(false);
                else setInviteError(true);
              }}>
              <Label className="flex-col items-stretch">
                {copy("Email")}
                <Input required name="email" type="email" autoComplete="email" maxLength={254} />
              </Label>
              <Label className="flex-col items-stretch">
                {copy("Role")}
                <NativeSelect name="role" defaultValue="Editor">
                  {roles.map((role) => (
                    <option key={role} value={role}>
                      {roleName(copy, role)}
                    </option>
                  ))}
                </NativeSelect>
              </Label>
              <Label>
                <input className="size-4 accent-primary" type="checkbox" name="approver" /> {copy("Can approve posts")}
              </Label>
              {inviteError && (
                <p role="alert" className="text-sm text-destructive">
                  {copy("Could not create the invitation. Check the email address and try again.")}
                </p>
              )}
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {copy("Cancel")}
                  </Button>
                </DialogClose>
                <Button type="submit" disabled={busy}>
                  {copy("Send invitation")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </Card>
      {w.files.length > 0 && (
        <Card id="files" className="scroll-mt-28 gap-4 px-5 sm:px-6 lg:scroll-mt-20">
          <h2 className="text-lg font-semibold tracking-tight">{copy("Workspace files")}</h2>
          <p className="text-sm text-muted-foreground">
            {copy("Post attachments and reviewed files are retained. Remove unused uploads to free space.")}
          </p>
          {w.files.map((file) => (
            <div
              key={file.id}
              className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4 last:border-0">
              <span className="min-w-0 text-sm wrap-anywhere">{file.filename}</span>
              <Button variant="outline" size="sm" onClick={() => void run({ action: "removeFile", fileId: file.id })}>
                {copy("Remove unused file")}
              </Button>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

/** Kept apart from the other settings so it can come last, after posting slots and categories. */
export function DeleteTeamWorkspace({
  workspace: w,
  run,
  busy,
  actionError,
}: {
  workspace: Workspace;
  run: Run;
  busy: boolean;
  actionError: string;
}) {
  const { copy } = useUiCopy();
  const [deleting, setDeleting] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  return (
    <Card id="danger-zone" className="scroll-mt-28 gap-4 border-destructive/40 px-5 sm:px-6 lg:scroll-mt-20">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{copy("Danger zone")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {copy("Deleting this workspace removes its posts, files, connections and members for good.")}
        </p>
      </div>
      <Button
        className="self-start"
        variant="destructive"
        onClick={() => {
          setConfirmation("");
          setDeleting(true);
        }}>
        {copy("Delete workspace")}
      </Button>
      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy("Delete workspace")}</DialogTitle>
            <DialogDescription>
              {copy(
                "This permanently removes all drafts and posts, scheduled posts, files, connections and members from this workspace.",
              )}
            </DialogDescription>
          </DialogHeader>
          <Label className="flex-col items-stretch">
            {copy("Type {{name}} to confirm", { name: w.name })}
            <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
          </Label>
          {actionError && <p role="alert">{actionError}</p>}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{copy("Cancel")}</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={busy || confirmation !== w.name}
              onClick={() => void run({ action: "deleteWorkspace", name: confirmation })}>
              {copy("Delete workspace")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
