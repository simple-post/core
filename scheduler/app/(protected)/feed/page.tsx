"use client";

import { FeedViewer } from "@/components/feed/feed-viewer";
import { Navbar } from "@/components/navbar";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function FeedPage() {
  const { hasFeature, isPending } = useFeatures();
  const { id } = useWorkspaceScope();
  const readOnly = useWorkspaceReadOnly();
  const { copy } = useUiCopy();
  const enabled = !id && hasFeature("FEED");
  return (
    <div className="flex h-dvh flex-col">
      <div className={enabled ? "hidden md:contents" : "contents"}>
        <Navbar />
      </div>
      {enabled ? (
        <FeedViewer readOnly={readOnly} />
      ) : (
        <main className="mx-auto max-w-5xl px-6 py-16">
          <p className="text-sm text-muted-foreground">
            {isPending ? copy("Loading feed…") : copy("The Feed is unavailable for this account.")}
          </p>
        </main>
      )}
    </div>
  );
}
