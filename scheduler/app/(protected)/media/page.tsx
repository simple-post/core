"use client";

import { useContext } from "react";

import { Library } from "@/components/media-library/library";
import { Navbar } from "@/components/navbar";
import { MediaContext } from "@/components/partner-context";
import { useFeatures } from "@/hooks/use-features";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";

export default function MediaPage() {
  const { hasFeature, isPending } = useFeatures();
  const { id, requested } = useWorkspaceScope();
  // Feature observers can settle before the layout mounts the workspace upload queue.
  const media = useContext(MediaContext);
  const allowed = (!requested || !!id) && hasFeature("MEDIA");
  return (
    <>
      <Navbar />
      <main className="w-full min-w-0 px-3 pt-2 pb-24 sm:px-6 lg:px-8">
        {allowed && media && media.workspaceId === id ? (
          <Library key={id} />
        ) : isPending || allowed ? (
          "Loading…"
        ) : (
          "Media is unavailable."
        )}
      </main>
    </>
  );
}
