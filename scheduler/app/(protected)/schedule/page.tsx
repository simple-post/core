"use client";

import { useSearchParams } from "next/navigation";

import { TrialScheduleNotice } from "@/components/billing/trial-post-allowance";
import { CreatePostWebMcp } from "@/components/create-post-webmcp";
import { Navbar } from "@/components/navbar";
import { PhotoComposerImport } from "@/components/photo-composer-import";
import { PreviewImport } from "@/components/preview-import";
import { SchedulePostForm } from "@/components/schedule-post-form";
import { UiCopy } from "@/components/ui-copy";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function SchedulePage() {
  const handoff = useSearchParams().get("fromPhoto");
  const id = useWorkspaceScope().id;
  const { copy } = useUiCopy();
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        <div className="mb-6 animate-reveal">
          <div className="flex items-center gap-3">
            <div className="section-kicker !mb-0">
              <span className="section-kicker-dot" />
              <span className="section-kicker-label">{copy("Compose")}</span>
            </div>
            <span className="h-3 w-px bg-border" />
            <h1 className="text-xl font-semibold tracking-[-0.025em] text-foreground">
              <UiCopy source="Create a <part1>post</part1>" components={{ part1: <span className="text-primary" /> }} />
            </h1>
          </div>
        </div>
        {id ? (
          <TeamScreen key={id} id={id} view="compose" embedded />
        ) : handoff ? (
          <PhotoComposerImport key={handoff} id={handoff} />
        ) : (
          <>
            <CreatePostWebMcp />
            <TrialScheduleNotice />
            <PreviewImport />
            <SchedulePostForm />
          </>
        )}
      </main>
    </div>
  );
}
