"use client";

import { useQuery } from "@tanstack/react-query";

import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { useWorkspaceIndex } from "./switcher";
import { request, teamPollInterval, type Workspace } from "./types";

export function teamWorkspacePath(id: string) {
  return "/api/v1/workspaces/" + encodeURIComponent(id);
}

/** The full workspace (posts, files, members) once the member's workspace index confirms access. */
export function useTeamWorkspace(id: string) {
  const { copy } = useUiCopy();
  const { data: session } = useSession();
  const index = useWorkspaceIndex();
  const query = useQuery({
    queryKey: ["team-workspace", session?.user.id, id],
    enabled: !!index.current,
    staleTime: 0,
    refetchInterval: (query) => teamPollInterval(query.state.data?.posts),
    queryFn: () => request<Workspace>(copy, teamWorkspacePath(id)),
  });
  return { ...index, query };
}
