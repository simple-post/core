"use client";

import { useQuery } from "@tanstack/react-query";

import { useSession } from "@/lib/auth/auth-client";
import type { PlatformSupport, SupportFeature } from "@/lib/platform-support";

/** Platforms a feature works for, and those still coming soon, for the signed-in account and workspace. */
export function usePlatformSupport(feature: SupportFeature, workspaceId?: string, enabled = true) {
  const { data: session } = useSession();
  return useQuery({
    queryKey: ["platform-support", session?.user.id, feature, workspaceId],
    enabled: enabled && !!session?.user.id,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<PlatformSupport> => {
      const query = new URLSearchParams({ feature });
      if (workspaceId) query.set("workspace", workspaceId);
      const response = await fetch(`/api/dashboard/platform-support?${query}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load supported platforms");
      return response.json();
    },
  });
}
