"use client";

import { useSearchParams } from "next/navigation";

import { CreatePostWebMcp } from "@/components/create-post-webmcp";
import { Navbar } from "@/components/navbar";
import { PhotoComposerImport } from "@/components/photo-composer-import";
import { PreviewImport } from "@/components/preview-import";
import { SchedulePostForm } from "@/components/schedule-post-form";
import { ComposerHeading } from "@/components/visual/post-composer";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";

export default function SchedulePage() {
  const handoff = useSearchParams().get("fromPhoto");
  const id = useWorkspaceScope().id;
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        <div className="mb-6 animate-reveal">
          <ComposerHeading />
        </div>
        {id ? (
          <TeamScreen key={id} id={id} view="compose" embedded />
        ) : handoff ? (
          <PhotoComposerImport key={handoff} id={handoff} />
        ) : (
          <>
            <CreatePostWebMcp />
            <PreviewImport />
            <SchedulePostForm />
          </>
        )}
      </main>
    </div>
  );
}
