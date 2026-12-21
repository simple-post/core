/** A workspace import belongs only to its workspace, even when its creator owns the connected account. */
export const personalPostScope = {
  OR: [{ importedNativeAccountId: null }, { importedNativeAccount: { workspaceId: null } }],
};
