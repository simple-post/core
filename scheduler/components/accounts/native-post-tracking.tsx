"use client";
import { useEffect, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { queryKeys } from "@/lib/query-client";
import type { ConnectedAccount } from "@/types";

export function NativePostTracking({
  account,
  workspaceId,
  canManage,
}: {
  account: ConnectedAccount;
  workspaceId: string | null;
  canManage: boolean;
}) {
  const { t, locale } = useUiTranslation();
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  const enabled = Boolean(account.nativeTrackingEnabled);
  const policy = account.nativeTrackingPolicy;
  const linkedinDisabled = account.platform === "linkedin" && !policy?.linkedinEnabled;
  const automaticHours = policy?.automaticHours;
  const eligible = automaticHours != null && !linkedinDisabled;
  const telegram = account.platform === "telegram";
  const isX = account.platform === "x" || account.platform === "twitter";
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [scanStatus, setScanStatus] = useState<
    | "nativeTrackingScanFinished"
    | "nativeTrackingScanContinues"
    | "nativeTrackingScanNextScheduled"
    | "nativeTrackingNoNewPosts"
  >();
  const [setup, setSetup] = useState<{ url: string; secret: string }>();
  const [posts, setPosts] = useState<Array<{ id: string; message: string; publishedAt: string; url?: string }>>();
  const [next, setNext] = useState<string | null>();
  const [now, setNow] = useState(Date.now);
  const manualAvailableAt = policy?.manualAvailableAt ? Date.parse(policy.manualAvailableAt) : 0;
  const cooldown = manualAvailableAt > now;
  const error = actionError ?? account.nativeTrackingError;

  useEffect(() => {
    if (!manualAvailableAt) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, manualAvailableAt - Date.now()) + 1);
    return () => window.clearTimeout(timer);
  }, [manualAvailableAt]);

  async function request(method: string, scan = false, before?: string) {
    const path = `/api/v1/accounts/${encodeURIComponent(account.id)}/native-posts${scan ? "/scan" : ""}`;
    const url = new URL(path, window.location.origin);
    if (workspaceId) url.searchParams.set("workspace", workspaceId);
    if (before) url.searchParams.set("before", before);
    const response = await fetch(url, { method });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : copy("Error"));
    return result;
  }

  async function fetchPosts(before?: string) {
    const result = await request("GET", false, before);
    setPosts((current) => (before ? [...(current ?? []), ...result.posts] : result.posts));
    setNext(result.next);
  }

  async function load(before?: string) {
    setBusy(true);
    setActionError(undefined);
    try {
      await fetchPosts(before);
    } catch (error_) {
      setActionError(error_ instanceof Error ? error_.message : copy("Error"));
    } finally {
      setBusy(false);
    }
  }

  async function changeTracking(action: "enable" | "disable" | "scan") {
    setBusy(true);
    setActionError(undefined);
    setScanStatus(undefined);
    try {
      const result = await request(action === "disable" ? "DELETE" : "POST", action === "scan");
      if (action === "scan") {
        if (result.hasMore) {
          setScanStatus(isX ? "nativeTrackingScanNextScheduled" : "nativeTrackingScanContinues");
        } else {
          setScanStatus(result.imported ? "nativeTrackingScanFinished" : "nativeTrackingNoNewPosts");
        }
        if (posts) await fetchPosts();
      } else {
        const key = workspaceId ? [...queryKeys.accounts, workspaceId] : queryKeys.accounts;
        queryClient.setQueryData<ConnectedAccount[]>(key, (accounts) =>
          accounts?.map((row) =>
            row.id === account.id
              ? { ...row, nativeTrackingEnabled: result.enabled, nativeTrackingError: undefined }
              : row,
          ),
        );
        setSetup(
          result.webhookPath && result.secret
            ? { url: new URL(result.webhookPath, window.location.origin).href, secret: result.secret }
            : undefined,
        );
      }
    } catch (error_) {
      setActionError(error_ instanceof Error ? error_.message : copy("Error"));
    } finally {
      // A provider error can still consume the owner's shared on-demand scan.
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 flex min-w-0 flex-wrap items-center gap-2 border-t border-border pt-4 [&>p]:w-full">
      {canManage && (
        <>
          {policy && (
            <p className="text-xs text-muted-foreground">
              {t(
                linkedinDisabled
                  ? "nativeTrackingLinkedInDisabled"
                  : automaticHours == null
                    ? "nativeTrackingPlanRequired"
                    : telegram
                      ? "nativeTrackingTelegram"
                      : "nativeTrackingImport",
              )}
            </p>
          )}
          {eligible && !telegram && (
            <p className="text-xs text-muted-foreground">
              {t("nativeTrackingCadence", { hours: automaticHours })} {isX && t("nativeTrackingXCost")}
            </p>
          )}
          {(eligible || enabled) && (
            <Button
              size="sm"
              className="h-auto min-h-9 max-w-full whitespace-normal wrap-anywhere"
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => changeTracking(enabled ? "disable" : "enable")}>
              {t(enabled ? "nativeTrackingStop" : "nativeTrackingStart")}
            </Button>
          )}
          {eligible && enabled && !telegram && (
            <>
              <Button
                size="sm"
                className="h-auto min-h-9 max-w-full whitespace-normal wrap-anywhere"
                variant="outline"
                type="button"
                disabled={busy || cooldown}
                onClick={() => changeTracking("scan")}>
                {t("nativeTrackingScanNow")}
              </Button>
              {cooldown && (
                <p className="text-xs text-muted-foreground">
                  {t("nativeTrackingNextManual", { time: new Date(manualAvailableAt).toLocaleString(locale) })}
                </p>
              )}
              {scanStatus && (
                <p role="status" className="text-xs text-muted-foreground">
                  {t(scanStatus)}
                </p>
              )}
            </>
          )}
        </>
      )}
      <Button
        size="sm"
        className="h-auto min-h-9 max-w-full whitespace-normal wrap-anywhere"
        type="button"
        variant="ghost"
        disabled={busy}
        onClick={() => (posts ? setPosts(undefined) : load())}>
        {t(posts ? "nativeTrackingHide" : "nativeTrackingShow")}
      </Button>
      {posts &&
        (posts.length > 0 ? (
          <ul className="w-full min-w-0 divide-y divide-border">
            {posts.map((post) => (
              <li key={post.id} className="py-2 text-sm wrap-anywhere">
                <time className="text-xs text-muted-foreground">
                  {new Date(post.publishedAt).toLocaleDateString(locale)}
                </time>{" "}
                <bdi>{post.message}</bdi>{" "}
                {post.url && (
                  <a
                    className="rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
                    href={post.url}
                    target="_blank"
                    rel="noreferrer">
                    {t("nativeTrackingOpen")}
                  </a>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs">{t("nativeTrackingEmpty")}</p>
        ))}
      {posts && next && (
        <Button
          size="sm"
          className="h-auto min-h-9 max-w-full whitespace-normal wrap-anywhere"
          variant="ghost"
          disabled={busy}
          onClick={() => load(next)}>
          {copy("Load more")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {enabled && setup && (
        <div className="w-full min-w-0 space-y-1 rounded-lg bg-muted p-3 text-xs">
          <p>{t("nativeTrackingRelay")}</p>
          <code dir="ltr" className="block break-all">
            {setup.url}
          </code>
          <code dir="ltr" className="block break-all">
            {setup.secret}
          </code>
        </div>
      )}
    </div>
  );
}
