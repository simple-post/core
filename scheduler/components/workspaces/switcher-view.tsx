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
import { cn } from "@/lib/utils";
import { workspaceColorHex } from "@/lib/workspaces/colors";

import { roleName } from "./role-name";
import { workspaceHref } from "./workspace-href";

import type { WorkspaceIndex } from "./types";

export type WorkspaceSwitcherCommand =
  | { action: "create"; name: string; icon: string; description: string }
  | { action: "accept"; inviteId: string; workspaceId: string };

export function WorkspaceSwitcherView({
  id,
  data,
  brandLogo,
  onSelect,
  onSubmit,
}: {
  id?: string | null;
  data: WorkspaceIndex;
  /** Stands in for the personal workspace until it has its own logo. */
  brandLogo: string;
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
  const settingsHref = !id || current?.role === "Admin" ? workspaceHref("/workspaces/settings", id) : undefined;
  const settingsLabel = copy("Settings for {{workspace}}", { workspace: active.name });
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
        <div className="flex w-fit max-w-full min-w-0 items-stretch rounded-lg lg:border lg:border-border">
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              aria-label={copy("Switch workspace: {{workspace}}", { workspace: active.name })}
              className={cn(
                "h-11 min-w-0 gap-1.5 px-1.5 lg:h-[2.125rem] lg:px-2.5",
                settingsHref && "lg:rounded-e-none",
              )}>
              <WorkspaceDot color={active.color} />
              <span className="truncate lg:max-w-56">{active.name}</span>
              <ChevronDown className="size-3 shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          {/* Phones have no room beside the name, so the same link sits in the menu there. */}
          {settingsHref && (
            <Link
              href={settingsHref}
              aria-label={settingsLabel}
              title={settingsLabel}
              className="hidden w-9 shrink-0 place-items-center rounded-e-lg border-s border-border text-foreground transition-colors hover:bg-secondary lg:grid">
              <Settings className="size-4" aria-hidden />
            </Link>
          )}
        </div>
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
          className="w-80 max-w-[calc(100vw-1.5rem)]">
          <WorkspaceMenuRow
            name={personalName}
            color={data.personal.color}
            logo={data.personal.logo ?? brandLogo}
            active={!id}
            select={() => onSelect()}
          />
          {data.workspaces.map((w) => (
            <WorkspaceMenuRow
              key={w.id}
              name={w.name}
              color={w.color}
              logo={w.logo}
              active={id === w.id}
              select={() => onSelect(w.id)}
              role={roleName(copy, w.role)}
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
          {(settingsHref || onSubmit) && <DropdownMenuSeparator className={onSubmit ? undefined : "lg:hidden"} />}
          {settingsHref && (
            <DropdownMenuItem asChild className="min-h-11 gap-2.5 lg:hidden [&>svg]:mx-1">
              <Link href={settingsHref}>
                <Settings /> {copy("Workspace settings")}
              </Link>
            </DropdownMenuItem>
          )}
          {onSubmit && (
            <DropdownMenuItem
              className="min-h-11 gap-2.5 lg:min-h-10 [&>svg]:mx-1"
              onSelect={() => {
                setError("");
                createAfterClose.current = true;
              }}>
              <Plus /> {copy("Create workspace")}
            </DropdownMenuItem>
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

/** The workspace's own image, or its initial in its color. */
function WorkspaceTile({ name, color, logo }: { name: string; color?: string; logo?: string | null }) {
  const accent = workspaceColorHex(color);
  if (logo) return <img src={logo} alt="" className="size-6 shrink-0 rounded-md object-cover" />;
  return (
    <span
      aria-hidden
      className="grid size-6 shrink-0 place-items-center rounded-md bg-secondary text-xs font-semibold text-foreground"
      style={accent ? { backgroundColor: `color-mix(in srgb, ${accent} 26%, var(--card))` } : undefined}>
      {[...name][0]?.toLocaleUpperCase()}
    </span>
  );
}

function WorkspaceMenuRow({
  name,
  role,
  active,
  select,
  ...tile
}: {
  name: string;
  color: string;
  logo?: string | null;
  role?: string;
  active: boolean;
  select: () => void;
}) {
  return (
    <DropdownMenuItem
      aria-label={name}
      aria-current={active || undefined}
      onSelect={select}
      className="min-h-11 gap-2.5 lg:min-h-10">
      <WorkspaceTile name={name} {...tile} />
      <span className="min-w-0 flex-1 leading-tight font-medium wrap-anywhere">
        {name}
        {role && <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{role}</span>}
      </span>
      {active && <Check className="shrink-0 text-primary" aria-hidden />}
    </DropdownMenuItem>
  );
}
