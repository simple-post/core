"use client";
import { use } from "react";

import { AccountCustomizePage } from "@/components/account-customize-page";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function DuplicateAccountSettingsPage({
  params,
}: {
  params: Promise<{ id: string; accountId: string }>;
}) {
  const { copy } = useUiCopy();
  const { id } = use(params);
  const workspace = useWorkspaceScope().id;
  return (
    <AccountCustomizePage
      backHref={workspaceHref(`/posts/${id}/duplicate`, workspace)}
      backLabel={copy("Back to duplicate post")}
    />
  );
}
