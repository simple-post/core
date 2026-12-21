"use client";

import { useSearchParams } from "next/navigation";

import { Navbar } from "@/components/navbar";
import { SocialInbox } from "@/components/social-inbox";
import { useWorkspaceIndex } from "@/components/workspaces/switcher";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { usePlatformSupport } from "@/hooks/use-platform-support";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function InboxPage() {
  const { hasFeature, isPending } = useFeatures();
  const readOnly = useWorkspaceReadOnly();
  const { copy } = useUiCopy();
  const { data: session } = useSession();
  const { id, requested, current, pending } = useWorkspaceIndex();
  const connection = useSearchParams().get("connection");
  const { data: platformSupport } = usePlatformSupport("inbox", id ?? undefined, hasFeature("SOCIAL_INBOX"));
  return (
    <>
      <Navbar />
      {hasFeature("SOCIAL_INBOX") && (!requested || current) ? (
        <SocialInbox
          key={id ?? "personal"}
          workspaceId={id ?? undefined}
          workspaceName={current?.name}
          viewerId={session?.user.id}
          canManage={!readOnly && (!id || current?.canManage === true)}
          connection={connection}
          platformSupport={platformSupport}
        />
      ) : (
        <main className="mx-auto max-w-5xl px-6 py-16">
          <p className="text-sm text-muted-foreground">
            {isPending || (requested && pending)
              ? copy("Loading inbox…")
              : copy("The social inbox is unavailable for this account.")}
          </p>
        </main>
      )}
    </>
  );
}
