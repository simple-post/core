"use client";

import { useContext, useEffect, useRef } from "react";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";

import { Navbar } from "@/components/navbar";
import { PartnerUserContext } from "@/components/partner-context";
import { PhotoComposerImport } from "@/components/photo-composer-import";
import { PhotoVideoComposerImport } from "@/components/photo-video-composer-import";
import { usePostDraft } from "@/components/post-draft-context";
import { SchedulePostForm } from "@/components/schedule-post-form";
import { ComposerHeading } from "@/components/visual/post-composer";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { useBillingStatus } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";

const ComposerVideo = dynamic(() => import("@/components/create-video").then((module) => module.ComposerVideo));

export default function SchedulePage() {
  const params = useSearchParams();
  const router = useRouter();
  const handoff = params.get("fromPhoto");
  const video = params.get("fromVideo");
  const revision = params.get("revision");
  const id = useWorkspaceScope().id;
  const { data: billing } = useBillingStatus();
  const { hasFeature } = useFeatures();
  const draft = usePostDraft();
  const userId = useContext(PartnerUserContext);
  const consumed = useRef(false);
  useEffect(() => {
    if (
      consumed.current ||
      !userId ||
      id ||
      !hasFeature("MEDIA") ||
      !draft.isHydrated ||
      params.get("fromMedia") !== "1"
    )
      return;
    const key = "media-handoff-" + userId;
    const value = sessionStorage.getItem(key);
    if (!value) return;
    consumed.current = true;
    sessionStorage.removeItem(key);
    draft.setMedia([...draft.media, ...JSON.parse(value)]);
    router.replace("/schedule");
  }, [userId, id, hasFeature, draft, params, router]);
  const startVideo = !id && params.get("createVideo") === "1" && hasFeature("VIDEO_EDITOR");
  const canPublish = !!(billing?.active || billing?.selfHosted);
  const showComposer = !startVideo || canPublish;
  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <main className="max-w-6xl mx-auto px-[clamp(18px,4vw,48px)] py-6">
        {showComposer && (video || id || handoff) && (
          <div className="mb-6 animate-reveal">
            <ComposerHeading />
          </div>
        )}
        {showComposer &&
          (video ? (
            <PhotoVideoComposerImport key={video + revision} id={video} revision={revision} />
          ) : id ? (
            <TeamScreen key={id} id={id} view="compose" embedded />
          ) : handoff ? (
            <PhotoComposerImport key={handoff} id={handoff} />
          ) : (
            <SchedulePostForm />
          ))}
        {startVideo && (
          <ComposerVideo
            media={draft.media}
            onMediaChange={draft.setMedia}
            onScheduleVideo={draft.isHydrated && canPublish ? () => draft.setPostingMode("schedule") : undefined}
            onCloseStandalone={() => {
              const next = new URLSearchParams(params.toString());
              next.delete("createVideo");
              router.replace(canPublish ? (next.size > 0 ? `/schedule?${next}` : "/schedule") : "/", { scroll: false });
            }}
          />
        )}
      </main>
    </div>
  );
}
