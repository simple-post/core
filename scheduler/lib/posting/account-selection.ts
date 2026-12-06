function selectionKey(userId: string, workspaceId?: string): string {
  const scope = workspaceId ? `workspace:${encodeURIComponent(workspaceId)}` : "personal";
  return `simplepost:post-account-selection:v1:${encodeURIComponent(userId)}:${scope}`;
}

export function preferredPostAccountIds(
  accounts: readonly { id: string }[],
  userId: string,
  workspaceId?: string,
): string[] | undefined {
  if (accounts.length === 1) return [accounts[0].id];
  if (accounts.length === 0) return;
  try {
    const stored = window.localStorage.getItem(selectionKey(userId, workspaceId));
    if (stored === null) return;
    const ids: unknown = JSON.parse(stored);
    if (!Array.isArray(ids)) return;
    const available = new Set(accounts.map((account) => account.id));
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && available.has(id)))];
  } catch {
    // The composer still works when browser storage is unavailable.
    return undefined;
  }
}

export function rememberPostAccountIds(accountIds: string[], userId: string, workspaceId?: string): void {
  try {
    window.localStorage.setItem(selectionKey(userId, workspaceId), JSON.stringify(accountIds));
  } catch {
    // The current selection still applies when browser storage is unavailable.
  }
}
