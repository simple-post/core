"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { ConnectedAccount } from "@/types";

export function NativePostTracking({
  account,
  workspaceId,
  readOnly,
}: {
  account: ConnectedAccount;
  workspaceId: string | null;
  readOnly: boolean;
}) {
  const { t, locale } = useUiTranslation();
  const { copy } = useUiCopy();
  const [enabled, setEnabled] = useState(Boolean(account.nativeTrackingEnabled));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(account.nativeTrackingError);
  const [setup, setSetup] = useState<{ url: string; secret: string }>();
  const [posts, setPosts] = useState<Array<{ id: string; message: string; publishedAt: string; url?: string }>>();
  const [next, setNext] = useState<string | null>();
  async function load(before?: string) {
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(`/api/v1/accounts/${encodeURIComponent(account.id)}/native-posts`, window.location.origin);
      if (workspaceId) url.searchParams.set("workspace", workspaceId);
      if (before) url.searchParams.set("before", before);
      const response = await fetch(url);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || copy("Error"));
      setPosts((current) => (before ? [...(current ?? []), ...result.posts] : result.posts));
      setNext(result.next);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : copy("Error"));
    } finally {
      setBusy(false);
    }
  }
  const telegram = account.platform === "telegram";
  async function toggle() {
    setBusy(true);
    setError(undefined);
    try {
      const path = `/api/v1/accounts/${encodeURIComponent(account.id)}/native-posts`;
      const response = await fetch(workspaceId ? `${path}?workspace=${encodeURIComponent(workspaceId)}` : path, {
        method: enabled ? "DELETE" : "POST",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : copy("Error"));
      setEnabled(result.enabled);
      setSetup(
        result.webhookPath && result.secret
          ? { url: new URL(result.webhookPath, window.location.origin).href, secret: result.secret }
          : undefined,
      );
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : copy("Error"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-2 space-y-1">
      {!readOnly && (
        <>
          <p className="text-xs text-muted-foreground">
            {telegram
              ? t("nativeTrackingTelegram")
              : account.platform === "x" || account.platform === "twitter"
                ? t("nativeTrackingXCost")
                : t("nativeTrackingImport")}
          </p>
          <Button size="sm" variant="outline" type="button" disabled={busy} onClick={toggle}>
            {t(enabled ? "nativeTrackingStop" : "nativeTrackingStart")}
          </Button>
        </>
      )}
      <Button
        size="sm"
        type="button"
        variant="ghost"
        disabled={busy}
        onClick={() => (posts ? setPosts(undefined) : load())}>
        {t(posts ? "nativeTrackingHide" : "nativeTrackingShow")}
      </Button>
      {posts &&
        (posts.length > 0 ? (
          <ul className="space-y-2">
            {posts.map((post) => (
              <li key={post.id} className="text-sm break-words">
                <time className="text-xs text-muted-foreground">
                  {new Date(post.publishedAt).toLocaleDateString(locale)}
                </time>{" "}
                <span>{post.message}</span>{" "}
                {post.url && (
                  <a className="underline" href={post.url} target="_blank" rel="noreferrer">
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
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => load(next)}>
          {copy("Load more")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {setup && (
        <div className="space-y-1 text-xs">
          <p>{t("nativeTrackingRelay")}</p>
          <code className="block break-all">{setup.url}</code>
          <code className="block break-all">{setup.secret}</code>
        </div>
      )}
    </div>
  );
}
