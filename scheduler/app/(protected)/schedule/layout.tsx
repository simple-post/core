"use client";

import type React from "react";

import { PostDraftProvider } from "@/components/post-draft-context";
import { ComposerScheduleProvider } from "@/components/scheduling/composer-schedule";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";

export default function ScheduleLayout({ children }: { children: React.ReactNode }) {
  // Personal and each team workspace keep their own new-post draft.
  const workspace = useWorkspaceScope().id ?? null;
  return (
    <PostDraftProvider key={workspace ?? "personal"} workspaceId={workspace}>
      {workspace ? children : <ComposerScheduleProvider>{children}</ComposerScheduleProvider>}
    </PostDraftProvider>
  );
}
