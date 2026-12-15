"use client";
import { Library } from "@/components/media-library/library";
import { Navbar } from "@/components/navbar";
import { useFeatures } from "@/hooks/use-features";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
export default function MediaPage() {
  const { hasFeature, isPending } = useFeatures();
  const { id } = useWorkspaceScope();
  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-6xl px-4 py-6">
        {!id && hasFeature("MEDIA") ? <Library /> : isPending ? "Loading…" : "Media is unavailable."}
      </main>
    </>
  );
}
