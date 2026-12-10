"use client";

import { AccountCustomizePage } from "@/components/account-customize-page";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function AdvancedAccountSettingsPage() {
  const { copy } = useUiCopy();
  const workspace = useWorkspaceScope().id;
  return (
    <AccountCustomizePage backHref={workspaceHref("/schedule", workspace)} backLabel={copy("Back to create post")} />
  );
}
