"use client";

import { FeedViewer } from "@/components/feed/feed-viewer";
import { Navbar } from "@/components/navbar";
import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function FeedPage() {
  const { hasFeature, isPending } = useFeatures();
  const { copy } = useUiCopy();
  return (
    <div className="flex h-dvh flex-col">
      <Navbar />
      {hasFeature("FEED") ? (
        <FeedViewer />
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
