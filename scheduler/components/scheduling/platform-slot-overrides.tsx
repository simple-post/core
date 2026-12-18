"use client";

import { useMemo, useState } from "react";

import { PlatformIconBadge } from "@/components/platform-icons";
import { ScopedSlotsEditor } from "@/components/scheduling/scoped-slots-editor";
import { NativeSelect } from "@/components/ui/native-select";
import { getPlatformName } from "@/components/visual/platforms";
import { useAccounts } from "@/hooks/use-accounts";
import type { PostingSlotScopeConfig } from "@/hooks/use-scheduling";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

function accountLabel(account: { platform: string; username?: string | null; displayName?: string | null }): string {
  const name = account.displayName || account.username;
  const platform = getPlatformName(account.platform);
  return name ? `${platform} · ${name}` : platform;
}

/**
 * Account-specific slot overrides for one parent scope: the workspace
 * (categoryId null) or one category. Each override edits its own slots; an
 * empty override inherits, so removing one clears its slots.
 */
export function AccountSlotOverrides({
  workspaceId,
  categoryId = null,
  scopes,
  canEdit,
}: {
  workspaceId: string | null;
  categoryId?: string | null;
  scopes: PostingSlotScopeConfig[];
  canEdit: boolean;
}) {
  const { copy } = useUiCopy();
  const { data: accounts = [] } = useAccounts(workspaceId);
  // Overrides added in the UI that have no saved slots yet.
  const [pending, setPending] = useState<string[]>([]);

  const saved = useMemo(
    () => scopes.filter((scope) => scope.categoryId === categoryId && scope.accountId !== null),
    [categoryId, scopes],
  );
  const shown = useMemo(
    () => [...new Set([...saved.map((scope) => scope.accountId as string), ...pending])],
    [pending, saved],
  );
  const byId = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const addable = accounts.filter((account) => !shown.includes(account.id));
  const dismiss = (accountId: string) =>
    setPending((current) => current.filter((candidate) => candidate !== accountId));

  return (
    <div className="space-y-3">
      {shown.length === 0 && !canEdit ? (
        <p className="text-sm text-muted-foreground">{copy("No account-specific slots.")}</p>
      ) : null}
      {shown.map((accountId) => {
        const account = byId.get(accountId);
        return (
          <div key={accountId} className="rounded-lg border border-border bg-background/40 p-3">
            <div className="mb-3 flex items-center gap-2">
              {account ? (
                <PlatformIconBadge platform={account.platform} className="size-6" iconClassName="text-[11px]" />
              ) : null}
              <h4 className="text-sm font-medium text-foreground">
                {account ? accountLabel(account) : copy("Disconnected account")}
              </h4>
            </div>
            <ScopedSlotsEditor
              workspaceId={workspaceId}
              categoryId={categoryId}
              accountId={accountId}
              saved={saved.find((scope) => scope.accountId === accountId)?.slots ?? []}
              canEdit={canEdit}
              removeLabel={copy("Remove override")}
              onRemoved={() => dismiss(accountId)}
              onSaved={(slots) => {
                if (slots.length > 0) dismiss(accountId);
              }}
            />
          </div>
        );
      })}
      {canEdit ? (
        addable.length > 0 ? (
          <NativeSelect
            aria-label={copy("Add an account override")}
            value=""
            className="h-9"
            onChange={(event) => {
              const accountId = event.target.value;
              if (accountId) setPending((current) => [...current, accountId]);
            }}>
            <option value="">{copy("Add override for an account…")}</option>
            {addable.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account)}
              </option>
            ))}
          </NativeSelect>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy("Connect an account to add account-specific slots.")}</p>
        ) : null
      ) : null}
    </div>
  );
}
