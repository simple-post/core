"use client";

import Link from "next/link";

import { Check, Settings } from "lucide-react";

import { AccountAvatar } from "@/components/account-avatar";
import { Button } from "@/components/ui/button";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useAccounts } from "@/hooks/use-accounts";
import { getPlatformById, getAccountDisplayName } from "@/lib/config";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { ConnectedAccount } from "@/types";

import { AccountRowPicker } from "./account-row-picker";

interface AccountSelectorProps {
  selectedAccountIds: string[];
  onSelectionChange: (accountIds: string[]) => void;
  title?: string;
  description?: string;
  maxSelections?: number;
  showAdvancedButton?: boolean;
  getAdvancedHref?: (accountId: string) => string;
  layout?: "list" | "grid" | "row";
  compact?: boolean;
  /** Lists this team workspace's accounts instead of Personal ones. */
  workspaceId?: string | null;
}

export function AccountSelector({
  selectedAccountIds,
  onSelectionChange,
  title,
  description,
  maxSelections,
  showAdvancedButton = false,
  getAdvancedHref,
  layout = "list",
  compact = false,
  workspaceId,
}: AccountSelectorProps) {
  const { copy, locale } = useUiCopy();
  const { data: accounts = [], isLoading: loading, isError, refetch } = useAccounts(workspaceId);

  const handleAccountToggle = (accountId: string) => {
    const isSelected = selectedAccountIds.includes(accountId);

    if (isSelected) {
      onSelectionChange(selectedAccountIds.filter((id) => id !== accountId));
    } else {
      if (maxSelections && selectedAccountIds.length >= maxSelections) {
        return; // Don't allow more selections than the limit
      }
      onSelectionChange([...selectedAccountIds, accountId]);
    }
  };

  const selectAll = () => {
    const allIds = accounts.map((a: ConnectedAccount) => a.id);
    const toSelect = maxSelections ? allIds.slice(0, maxSelections) : allIds;
    onSelectionChange(toSelect);
  };

  const clearAll = () => {
    onSelectionChange([]);
  };

  if (isError && accounts.length === 0)
    return (
      <div role="alert" className="flex items-center flex-wrap gap-2 rounded-xl border border-border p-3 text-sm">
        {copy("Failed to fetch accounts")}{" "}
        <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
          {copy("Retry")}
        </Button>
      </div>
    );
  if (loading) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="text-sm font-medium">{title ?? copy("Select Accounts")}</h3>
          {(description ?? copy("Choose which accounts to publish your content to")) && (
            <p className="text-sm text-muted-foreground mt-1">
              {description ?? copy("Choose which accounts to publish your content to")}
            </p>
          )}
        </div>
        <div className="grid gap-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="p-3 rounded border border-border animate-pulse">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-muted rounded-lg" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 bg-muted rounded w-1/3" />
                  <div className="h-3 bg-muted rounded w-1/4" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="text-sm font-medium">{title ?? copy("Select Accounts")}</h3>
          {(description ?? copy("Choose which accounts to publish your content to")) && (
            <p className="text-sm text-muted-foreground mt-1">
              {description ?? copy("Choose which accounts to publish your content to")}
            </p>
          )}
        </div>
        <div className="p-6 border border-dashed border-border rounded-xl bg-card text-center">
          <p className="text-sm text-muted-foreground mb-3">{copy("No accounts connected yet")}</p>
          <Button variant="outline" size="sm" asChild>
            <a href={workspaceHref("/accounts", workspaceId)}>{copy("Connect accounts")}</a>
          </Button>
        </div>
      </div>
    );
  }

  // Group accounts by platform for better organization
  const accountsByPlatform = accounts.reduce<Record<string, ConnectedAccount[]>>(
    (acc: Record<string, ConnectedAccount[]>, account: ConnectedAccount) => {
      if (!acc[account.platform]) {
        acc[account.platform] = [];
      }
      acc[account.platform].push(account);
      return acc;
    },
    {},
  );

  const renderAdvancedAction = (account: ConnectedAccount, isSelected: boolean) => {
    if (!showAdvancedButton || !getAdvancedHref || !isSelected) {
      return null;
    }

    return (
      <Button asChild variant="ghost" size="icon" className="h-8 w-8 shrink-0">
        <Link
          href={getAdvancedHref(account.id)}
          aria-label={copy("Settings for {{platform}}: {{account}}", {
            platform: getPlatformById(account.platform)?.name ?? account.platform,
            account: getAccountDisplayName(account),
          })}
          onClick={(event) => event.stopPropagation()}>
          <Settings className="h-4 w-4" />
        </Link>
      </Button>
    );
  };

  // Row layout: flat list of all accounts
  if (layout === "row") {
    return (
      <AccountRowPicker
        title={title ?? copy("Select Accounts")}
        description={description ?? copy("Choose which accounts to publish your content to")}
        compact={compact}
        selectedIds={selectedAccountIds}
        onToggle={handleAccountToggle}
        items={accounts.flatMap((account: ConnectedAccount) => {
          const platform = getPlatformById(account.platform);
          if (!platform) return [];
          const selected = selectedAccountIds.includes(account.id);
          const displayName = getAccountDisplayName(account);
          const label = account.username || displayName;
          const identity =
            displayName.toLowerCase() === label.toLowerCase() || displayName === `@${label}`
              ? displayName
              : `${displayName} (${label})`;
          return [
            {
              id: account.id,
              platform: account.platform,
              label,
              accessibleLabel: `${platform.name}: ${identity}`,
              disabled: !!(maxSelections && !selected && selectedAccountIds.length >= maxSelections),
              avatar: (
                <AccountAvatar
                  accountId={account.id}
                  avatarVersion={account.updatedAt}
                  profilePicture={account.profilePicture}
                  platform={platform.id}
                  size="sm"
                />
              ),
              action:
                showAdvancedButton && getAdvancedHref ? (
                  <Button asChild variant="ghost" size="icon" className="size-6 [&_svg]:size-3">
                    <Link
                      href={getAdvancedHref(account.id)}
                      aria-label={copy("Settings for {{platform}}: {{account}}", {
                        platform: platform.name ?? account.platform,
                        account: identity,
                      })}>
                      <Settings />
                    </Link>
                  </Button>
                ) : null,
            },
          ];
        })}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium">{title ?? copy("Select Accounts")}</h3>
          {(description ?? copy("Choose which accounts to publish your content to")) && (
            <p className="text-sm text-muted-foreground mt-1">
              {description ?? copy("Choose which accounts to publish your content to")}
            </p>
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          {copy("{{count, number}} selected", { count: selectedAccountIds.length })}
        </div>
      </div>

      {/* Quick Actions */}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={selectAll}
          disabled={maxSelections ? selectedAccountIds.length >= maxSelections : false}
          className="text-xs">
          {copy("Select All")}{" "}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={clearAll}
          disabled={selectedAccountIds.length === 0}
          className="text-xs bg-transparent">
          {copy("Clear")}{" "}
        </Button>
      </div>

      {/* Account List grouped by platform */}
      <div className="space-y-3">
        {(Object.entries(accountsByPlatform) as [string, ConnectedAccount[]][]).map(([platform, platformAccounts]) => {
          const platformConfig = getPlatformById(platform);
          if (!platformConfig) return null;

          return (
            <div key={platform} className="space-y-2">
              <div className="flex items-center gap-2 px-1">
                <div
                  className={`w-1.5 h-1.5 rounded-[1px] ${platformConfig.color === "bg-black" ? "bg-foreground" : platformConfig.color}`}
                />
                <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                  {platformConfig.name}
                </span>
              </div>

              {layout === "grid" ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {platformAccounts.map((account: ConnectedAccount) => {
                    const isSelected = selectedAccountIds.includes(account.id);
                    const isDisabled = !!(maxSelections && !isSelected && selectedAccountIds.length >= maxSelections);
                    const cardClass = `relative aspect-square rounded-lg border transition-colors ${
                      isSelected
                        ? "border-primary/50 bg-primary/5"
                        : isDisabled
                          ? "border-border bg-secondary/40 opacity-50"
                          : "border-border hover:border-border/80 hover:bg-secondary/40"
                    }`;

                    return (
                      <div key={account.id} className={cardClass}>
                        <button
                          type="button"
                          data-testid={`account-toggle-${account.platform}-${account.id}`}
                          aria-label={`${platformConfig.name}: ${getAccountDisplayName(account)}`}
                          aria-pressed={isSelected}
                          onClick={() => handleAccountToggle(account.id)}
                          disabled={isDisabled}
                          className="absolute inset-0 w-full h-full p-3 text-center disabled:cursor-not-allowed">
                          {isSelected && <Check className="absolute top-2 left-2 h-4 w-4" />}
                          <div className="flex h-full flex-col items-center justify-center gap-2">
                            <AccountAvatar
                              accountId={account.id}
                              avatarVersion={account.updatedAt}
                              profilePicture={account.profilePicture}
                              platform={platformConfig.id}
                              size="md"
                            />
                            <div className="text-xs font-medium leading-tight line-clamp-2">
                              <bdi>{getAccountDisplayName(account)}</bdi>
                            </div>
                          </div>
                        </button>
                        {showAdvancedButton && isSelected && getAdvancedHref ? (
                          <Button asChild variant="ghost" size="icon" className="absolute top-2 right-2 z-10 h-7 w-7">
                            <Link
                              href={getAdvancedHref(account.id)}
                              aria-label={copy("Settings for {{platform}}: {{account}}", {
                                platform: platformConfig.name ?? account.platform,
                                account: getAccountDisplayName(account),
                              })}
                              onClick={(event) => event.stopPropagation()}>
                              <Settings className="h-4 w-4" />
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="grid gap-2">
                  {platformAccounts.map((account: ConnectedAccount) => {
                    const isSelected = selectedAccountIds.includes(account.id);
                    const isDisabled = !!(maxSelections && !isSelected && selectedAccountIds.length >= maxSelections);
                    const containerClass = `p-3 rounded border transition-colors text-sm flex items-center gap-3 ${
                      isSelected
                        ? "border-primary/50 bg-primary/5"
                        : isDisabled
                          ? "border-border bg-secondary/40 opacity-50"
                          : "border-border hover:border-border/80 hover:bg-secondary/40"
                    }`;

                    return (
                      <div key={account.id} className={containerClass}>
                        <button
                          type="button"
                          data-testid={`account-toggle-${account.platform}-${account.id}`}
                          aria-label={`${platformConfig.name}: ${getAccountDisplayName(account)}`}
                          aria-pressed={isSelected}
                          onClick={() => handleAccountToggle(account.id)}
                          disabled={isDisabled}
                          className="flex-1 text-left disabled:cursor-not-allowed">
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3">
                              <AccountAvatar
                                accountId={account.id}
                                avatarVersion={account.updatedAt}
                                profilePicture={account.profilePicture}
                                platform={platformConfig.id}
                                size="sm"
                              />
                              <div>
                                <div className="font-medium">
                                  <bdi>{getAccountDisplayName(account)}</bdi>
                                </div>
                                {account.email && (
                                  <div className="text-xs text-muted-foreground mt-0.5">{account.email}</div>
                                )}
                              </div>
                            </div>

                            {isSelected && <Check className="h-4 w-4" />}
                          </div>
                        </button>
                        {renderAdvancedAction(account, isSelected)}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Selection Summary */}
      {selectedAccountIds.length > 0 && (
        <div className="p-3 rounded-lg border border-border bg-card text-sm">
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground mb-1.5">
            {copy("Publishing to")}{" "}
          </p>
          <div className="text-foreground">
            {new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(
              selectedAccountIds.flatMap((accountId) => {
                const account = accounts.find((a: ConnectedAccount) => a.id === accountId);
                return account ? [getAccountDisplayName(account)] : [];
              }),
            )}
          </div>
        </div>
      )}

      {/* Validation Message */}
      {selectedAccountIds.length === 0 && (
        <p className="text-xs text-muted-foreground">{copy("Select at least one account to publish your content")}</p>
      )}
    </div>
  );
}
