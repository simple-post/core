"use client";
import { Library } from "@/components/media-library/library";
import { Navbar } from "@/components/navbar";
import { useFeatures } from "@/hooks/use-features";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
export default function MediaPage() {
  const { hasFeature, isPending } = useFeatures();
  const { id, requested } = useWorkspaceScope();
  return (
    <>
      <Navbar />
      <main className="w-full min-w-0 px-3 pt-2 pb-24 sm:px-6 lg:px-8">
        {(!requested || id) && hasFeature("MEDIA") ? (
          <Library key={id} />
        ) : isPending ? (
          "Loading…"
        ) : (
          "Media is unavailable."
        )}
      </main>
    </>
  );
}
