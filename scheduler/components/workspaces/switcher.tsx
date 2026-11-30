"use client";
import { useState } from "react";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { useQuery } from "@tanstack/react-query";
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
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { workspaceColorHex } from "@/lib/workspaces/colors";

import { json, request, type WorkspaceIndex } from "./types";

export function workspaceHref(path: string, id?: string | null) {
  return id ? `${path}${path.includes("?") ? "&" : "?"}workspace=${encodeURIComponent(id)}` : path;
}
export function useWorkspaceIndex() {
  const { copy } = useUiCopy();
  const { id, requested, enabled, isPending: featuresPending } = useWorkspaceScope();
  const { data: session } = useSession();
  const query = useQuery({
    queryKey: ["workspaces", session?.user.id],
    enabled,
    queryFn: () => request<WorkspaceIndex>(copy, "/api/v1/workspaces"),
  });
  const data = enabled ? query.data : undefined;
  return {
    id,
    requested,
    enabled,
    data,
    pending: featuresPending || (enabled && query.isPending),
    indexError: query.error,
    current: data?.workspaces.find((w) => w.id === id),
    refresh: query.refetch,
  };
}

export function WorkspaceSwitcher() {
  const { copy } = useUiCopy();
  const { id, data, refresh } = useWorkspaceIndex();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  if (!data) return null;
  const current = data.workspaces.find((w) => w.id === id);
  const active = current ?? data.personal;
  const switchPath = ["/accounts", "/analytics", "/inbox", "/workspaces/settings"].includes(pathname) ? pathname : "/";
  async function submit(body: object) {
    setBusy(true);
    setError("");
    try {
      const workspace = await request<{ id: string }>(copy, "/api/v1/workspaces", json(body));
      await refresh();
      setCreating(false);
      router.push(workspaceHref("/", workspace.id));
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
        <DropdownMenuContent align="start" className="min-w-64">
          <WorkspaceMenuRow
            name={data.personal.name}
            color={data.personal.color}
            logo={data.personal.logo}
            active={!id}
            select={() => router.push(switchPath)}
            settingsHref="/workspaces/settings"
          />
          {data.workspaces.map((w) => (
            <WorkspaceMenuRow
              key={w.id}
              name={w.name}
              color={w.color}
              logo={w.logo}
              active={id === w.id}
              select={() => router.push(workspaceHref(switchPath, w.id))}
              settingsHref={w.role === "Admin" ? workspaceHref("/workspaces/settings", w.id) : undefined}
            />
          ))}
          {data.invites.map((i) => (
            <DropdownMenuItem
              disabled={busy}
              key={i.id}
              onSelect={() => void submit({ action: "accept", workspaceId: i.workspaceId, inviteId: i.id })}>
              {copy("Join {{workspace}}", { workspace: i.workspace.name })}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setError("");
              setCreating(true);
            }}>
            <Plus /> {copy("Create workspace")}
          </DropdownMenuItem>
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
              void submit({ name: new FormData(e.currentTarget).get("name"), icon: "◉", description: "" });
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
