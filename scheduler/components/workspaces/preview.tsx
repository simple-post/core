import { PlatformPostPreview } from "@/features/platform-preview/platform-post-preview";
import type { Variant } from "@/lib/workspaces/contracts";

import { variantMedia, workspaceFileUrl, workspaceThread } from "./media";
import { variantKey, type FileInfo, type Workspace } from "./types";

export { variantMedia, workspaceFileUrl, workspaceMedia, workspaceThread } from "./media";

export function WorkspacePreview({
  workspace,
  variants,
  activeId,
  onAccountChange,
  files = workspace.files,
  date,
  pdfPreviewEnabled = false,
}: {
  workspace: Workspace;
  variants: Variant[];
  activeId?: string;
  onAccountChange?: (accountId: string) => void;
  files?: FileInfo[];
  date?: Date;
  pdfPreviewEnabled?: boolean;
}) {
  const accounts = variants.map((v) => {
    const account = workspace.accounts.find((a) => a.id === v.accountId);
    return {
      id: variantKey(v),
      platform: v.platform,
      username: account?.username ?? null,
      displayName: v.destination?.label ?? account?.displayName ?? workspace.name,
      email: null,
      profilePicture: account?.profilePicture ?? null,
      updatedAt: account?.updatedAt ? new Date(account.updatedAt) : undefined,
      platformAccountId: v.destination?.platformAccountId ?? v.platform,
    };
  });
  return (
    <PlatformPostPreview
      byAccount
      activeAccountId={activeId}
      onAccountChange={onAccountChange}
      message=""
      media={[]}
      selectedAccounts={accounts}
      accountOptions={Object.fromEntries(
        variants.map((v) => {
          const thumbnail = files.find((file) => file.id === v.thumbnailFileId);
          return [
            variantKey(v),
            thumbnail ? { ...v.options, thumbnailUrl: workspaceFileUrl(workspace.id, thumbnail) } : v.options,
          ];
        }),
      )}
      accountOverrides={Object.fromEntries(
        variants.map((v) => [
          variantKey(v),
          {
            message: v.caption,
            media: variantMedia(workspace.id, files, v),
            thread: workspaceThread(workspace.id, files, v),
          },
        ]),
      )}
      previewDate={date}
      pdfPreviewEnabled={pdfPreviewEnabled}
    />
  );
}
