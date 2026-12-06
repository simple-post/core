import { PlatformPostPreview } from "@/features/platform-preview/platform-post-preview";
import type { Variant } from "@/lib/workspaces/contracts";
import type { MediaFile, ThreadSegment } from "@/types";

import { variantKey, type FileInfo, type Workspace } from "./types";

export function workspaceMedia(workspaceId: string, file: FileInfo, size = file.size ?? 0): MediaFile {
  return {
    id: file.id,
    filename: file.filename,
    contentType: file.mime,
    type: file.mime.startsWith("video/") ? "video" : "image",
    url: file.url ?? `/api/v1/workspaces/${workspaceId}/files/${file.id}`,
    size,
  };
}
export function variantMedia(id: string, files: FileInfo[], variant?: Pick<Variant, "fileIds">) {
  return (variant?.fileIds ?? []).flatMap((key) => {
    const file = files.find((f) => f.id === key);
    return file ? [workspaceMedia(id, file)] : [];
  });
}
export function workspaceThread(id: string, files: FileInfo[], variant: Variant): ThreadSegment[] {
  return (variant.thread ?? []).map((segment) => ({
    message: segment.message,
    media: variantMedia(id, files, segment),
  }));
}
export function WorkspacePreview({
  workspace,
  variants,
  activeId,
  onAccountChange,
  files = workspace.files,
  date,
}: {
  workspace: Workspace;
  variants: Variant[];
  activeId?: string;
  onAccountChange?: (accountId: string) => void;
  files?: FileInfo[];
  date?: Date;
}) {
  const accounts = variants.map((v) => {
    const account = workspace.accounts.find((a) => a.id === v.accountId);
    return {
      id: variantKey(v),
      platform: v.platform,
      username: account?.username ?? null,
      displayName: v.destination?.label ?? account?.displayName ?? workspace.name,
      email: null,
      profilePicture: null,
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
        variants.map((v) => [
          variantKey(v),
          v.thumbnailFileId
            ? { ...v.options, thumbnailUrl: `/api/v1/workspaces/${workspace.id}/files/${v.thumbnailFileId}` }
            : v.options,
        ]),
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
    />
  );
}
