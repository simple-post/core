"use client";

import { useSearchParams } from "next/navigation";

import { CreatePostWebMcp } from "@/components/create-post-webmcp";
import { Navbar } from "@/components/navbar";
import { PhotoComposerImport } from "@/components/photo-composer-import";
import { PhotoVideoComposerImport } from "@/components/photo-video-composer-import";
import { PreviewImport } from "@/components/preview-import";
import { SchedulePostForm } from "@/components/schedule-post-form";
import { ComposerHeading } from "@/components/visual/post-composer";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";

export default function SchedulePage() {
  const params = useSearchParams();
  const handoff = params.get("fromPhoto");
  const video = params.get("fromVideo");
  const revision = params.get("revision");
  const id = useWorkspaceScope().id;
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        <div className="mb-6 animate-reveal">
          <ComposerHeading />
        </div>
        {video ? (
          <PhotoVideoComposerImport key={video + revision} id={video} revision={revision} />
        ) : id ? (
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
