"use client";

import { AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ValidationIssueList } from "@/components/validation-issue-list";
import { getAccountDisplayName, getPlatformName } from "@/components/visual/platforms";
import { SectionLink as Link } from "@/components/visual/section-link";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { DisplayAccount } from "@/lib/validation/issue-display";
import type { ValidationResultByPlatform } from "@/lib/validation/post-validation";
import type { ConnectedAccount, ConnectedAccountCredentialStatus } from "@/types";

type NoticeAccount = Pick<ConnectedAccount, "id" | "platform" | "username" | "displayName" | "platformAccountId"> & {
  email?: string | null;
  credentialStatus?: Pick<ConnectedAccountCredentialStatus, "severity"> | null;
};

/** Selected accounts that cannot publish until they are reconnected. */
export function disconnectedAccounts<T extends NoticeAccount>(
  accounts: T[],
  validation?: Pick<ValidationResultByPlatform, "summary"> | null,
): T[] {
  const rejected = new Set(
    (validation?.summary.errors ?? [])
      .filter((issue) => issue.code === "account_unauthorized")
      .map((issue) => issue.meta?.accountId),
  );
  return accounts.filter((account) => account.credentialStatus?.severity === "error" || rejected.has(account.id));
}

/**
 * Says next to the submit button why a post cannot go out. The full validation sits beside or above
 * the form, where it is easily off-screen when the button is pressed.
 */
export function ComposerSubmitNotice({
  accounts,
  validation,
  showErrors,
  failure,
  draft,
  reconnectHref,
  onReconnect,
  onRemove,
}: {
  accounts: NoticeAccount[];
  validation?: (Pick<ValidationResultByPlatform, "summary"> & { accounts?: DisplayAccount[] }) | null;
  /** After a submit attempt, so an untouched form stays quiet. */
  showErrors?: boolean;
  failure?: string | null;
  /** A draft can be saved with a broken connection. */
  draft?: boolean;
  reconnectHref: (accountId: string) => string;
  /** Return false to stay on the page, e.g. when the edits could not be kept. */
  onReconnect?: (accountId: string) => boolean | void;
  onRemove: (accountId: string) => void;
}) {
  const { copy } = useUiCopy();
  if (draft) return null;
  const broken = disconnectedAccounts(accounts, validation);
  const errors = showErrors
    ? (validation?.summary.errors ?? []).filter((issue) => issue.code !== "account_unauthorized")
    : [];
  const message = showErrors ? failure : null;
  if (broken.length === 0 && errors.length === 0 && !message) return null;
  return (
    <div
      role="alert"
      className="scroll-mb-24 space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm">
      <p className="flex items-center gap-1.5 font-medium text-destructive">
        <AlertTriangle className="size-3.5 shrink-0" />
        {copy("This post can't be published yet")}
      </p>
      {broken.map((account) => (
        <div key={account.id} className="space-y-2">
          <p className="wrap-anywhere">
            {copy(
              "{{platform}} · {{account}} needs to be reconnected. Until then, this post won't go out to any account.",
              {
                platform: getPlatformName(account.platform),
                account: account.username || getAccountDisplayName({ ...account, email: account.email ?? null }),
              },
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <Link
                data-keeps-draft=""
                href={reconnectHref(account.id)}
                onClick={(event) => {
                  if (onReconnect?.(account.id) === false) event.preventDefault();
                }}>
                {copy("Reconnect")}
              </Link>
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onRemove(account.id)}>
              {copy("Remove from this post")}
            </Button>
          </div>
        </div>
      ))}
      {message && <p className="text-muted-foreground wrap-anywhere">{message}</p>}
      {errors.length > 0 && <ValidationIssueList issues={errors} accounts={validation?.accounts} />}
    </div>
  );
}
