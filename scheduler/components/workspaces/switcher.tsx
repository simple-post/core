"use client";

import { usePathname, useRouter } from "next/navigation";

import { useQuery } from "@tanstack/react-query";

import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { WorkspaceSwitcherView } from "./switcher-view";
import { json, request, type WorkspaceIndex } from "./types";
import { workspaceHref } from "./workspace-href";
export { workspaceHref } from "./workspace-href";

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
  const { id, data, pending, refresh } = useWorkspaceIndex();
  const router = useRouter();
  const pathname = usePathname();
  const switchPath = ["/accounts", "/analytics", "/inbox", "/workspaces/settings"].includes(pathname) ? pathname : "/";
  // Hold the space so the navigation beside it does not jump once the workspaces load.
  if (!data)
    return pending ? (
      <div aria-hidden className="h-11 w-40 animate-pulse rounded-lg bg-secondary/60 lg:h-[2.125rem] lg:w-[13.25rem]" />
    ) : null;
  return (
    <WorkspaceSwitcherView
      id={id}
      data={data}
      brandLogo="/simplepost-logo.png"
      onSelect={(next) => router.push(workspaceHref(switchPath, next))}
      onSubmit={async (command) => {
        const workspace = await request<{ id: string }>(copy, "/api/v1/workspaces", json(command));
        await refresh();
        router.push(workspaceHref("/", workspace.id));
      }}
    />
  );
}
