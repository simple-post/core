"use client";

import { useState, useRef } from "react";

import { Check, ChevronDown, Plus, Settings } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionLink as Link } from "@/components/visual/section-link";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { workspaceColorHex } from "@/lib/workspaces/colors";

import { workspaceHref } from "./workspace-href";

import type { WorkspaceIndex } from "./types";

export type WorkspaceSwitcherCommand =
  | { action: "create"; name: string; icon: string; description: string }
  | { action: "accept"; inviteId: string; workspaceId: string };

export function WorkspaceSwitcherView({
  id,
  data,
  onSelect,
  onSubmit,
}: {
  id?: string | null;
  data: WorkspaceIndex;
  onSelect: (id?: string) => void;
  onSubmit?: (command: WorkspaceSwitcherCommand) => Promise<void>;
}) {
  const { copy } = useUiCopy();
  const createAfterClose = useRef(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = data.workspaces.find((w) => w.id === id);
  const personalName = data.personal.name === "Personal Workspace" ? copy("Personal Workspace") : data.personal.name;
  const active = current ?? { ...data.personal, name: personalName };
  async function submit(command: WorkspaceSwitcherCommand) {
    if (!onSubmit) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit(command);
      setCreating(false);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : copy("Could not update workspace"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            aria-label={copy("Switch workspace: {{workspace}}", {
              workspace: active?.name ?? copy("Personal Workspace"),
            })}
            className="h-11 max-w-full min-w-0 gap-1.5 px-1.5 lg:h-9 lg:px-2">
            <WorkspaceDot color={active?.color} />
            <span className="truncate lg:max-w-44">{active?.name ?? copy("Personal Workspace")}</span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          onCloseAutoFocus={(event) => {
            // Wait for the menu to release its modal pointer lock before mounting the dialog.
            if (createAfterClose.current) {
              event.preventDefault();
              createAfterClose.current = false;
              setCreating(true);
            }
          }}
          align="start"
          className="min-w-64">
          <WorkspaceMenuRow
            name={personalName}
            color={data.personal.color}
            logo={data.personal.logo}
            active={!id}
            select={() => onSelect()}
            settingsHref="/workspaces/settings"
          />
          {data.workspaces.map((w) => (
            <WorkspaceMenuRow
              key={w.id}
              name={w.name}
              color={w.color}
              logo={w.logo}
              active={id === w.id}
              select={() => onSelect(w.id)}
              settingsHref={w.role === "Admin" ? workspaceHref("/workspaces/settings", w.id) : undefined}
            />
          ))}
          {onSubmit &&
            data.invites.map((i) => (
              <DropdownMenuItem
                disabled={busy}
                key={i.id}
                onSelect={() => void submit({ action: "accept", workspaceId: i.workspaceId, inviteId: i.id })}>
                <span className="grid">
                  <strong>{copy("Join {{workspace}}", { workspace: i.workspace.name })}</strong>
                  <span className="text-xs wrap-anywhere">
                    {i.inviterEmail && <>{i.inviterEmail} · </>}
                    {i.role}
                    {i.approver && copy(" · Approver")}
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
          {onSubmit && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setError("");
                  createAfterClose.current = true;
                }}>
                <Plus /> {copy("Create workspace")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {!creating && error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{copy("Create workspace")}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submit({
                action: "create",
                name: String(new FormData(e.currentTarget).get("name")),
                icon: "◉",
                description: "",
              });
            }}>
            <Label className="flex-col items-stretch">
              {copy("Workspace name")}
              <Input name="name" maxLength={80} required autoFocus />
            </Label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button disabled={busy}>{copy("Create workspace")}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function WorkspaceDot({ color }: { color?: string }) {
  const accent = workspaceColorHex(color);
  return accent && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: accent }} />;
}

function pillForeground(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.040_45 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance > 0.179 ? "#000" : "#fff";
}

function WorkspaceMenuRow({
  name,
  color,
  logo,
  active,
  select,
  settingsHref,
}: {
  name: string;
  color: string;
  logo?: string | null;
  active: boolean;
  select: () => void;
  settingsHref?: string;
}) {
  const { copy } = useUiCopy();
  const accent = workspaceColorHex(color);
  return (
    <div role="group" aria-label={name} className="flex items-stretch gap-0.5">
      <DropdownMenuItem onSelect={select} className="min-h-10 min-w-0 flex-1 cursor-pointer lg:min-h-0">
        {logo && <img src={logo} alt="" className="size-4 shrink-0 rounded-sm object-cover" />}
        <span
          className="truncate rounded-full bg-muted px-2.5 py-0.5 font-medium text-foreground"
          style={accent ? { backgroundColor: accent, color: pillForeground(accent) } : undefined}>
          {name}
        </span>
        {active && <Check className="ms-auto shrink-0" aria-hidden />}
      </DropdownMenuItem>
      {settingsHref && (
        <DropdownMenuItem asChild className="cursor-pointer px-2.5">
          <Link
            href={settingsHref}
            aria-label={copy("Settings for {{workspace}}", { workspace: name })}
            title={copy("Settings for {{workspace}}", { workspace: name })}>
            <Settings className="size-4" aria-hidden />
          </Link>
        </DropdownMenuItem>
      )}
    </div>
  );
}
