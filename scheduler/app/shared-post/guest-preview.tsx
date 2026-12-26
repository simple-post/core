"use client";
import { useEffect, useState } from "react";

import Link from "next/link";

import { PublicPreviewStatus } from "@/components/public-preview-status";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PlatformPostPreview } from "@/features/platform-preview/platform-post-preview";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { SharedPreview } from "@/lib/post-shares/preview";

function request(token: string, action?: unknown) {
  return fetch("/api/v1/public-preview", {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, action }),
  });
}
export function GuestPreview() {
  const { copy } = useUiCopy();
  const [data, setData] = useState<SharedPreview>();
  const [loadError, setLoadError] = useState<"missing" | "retry">();
  const [token, setToken] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => {
    let current = true;
    const key = window.location.hash.slice(1);
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    async function load() {
      try {
        const response = key ? await request(key) : null;
        if (!current) return;
        if (!response || !response.ok) {
          setLoadError(!response || [400, 403, 404].includes(response.status) ? "missing" : "retry");
          return;
        }
        const preview = await response.json();
        if (current) {
          setData(preview);
          setToken(key);
        }
      } catch {
        if (current) setLoadError("retry");
      }
    }
    void load();
    return () => {
      current = false;
      window.removeEventListener("hashchange", reload);
    };
  }, []);
  if (!data) {
    const message =
      loadError === "missing"
        ? copy("Post not found")
        : loadError === "retry"
          ? copy("Something went wrong")
          : copy("Loading…");
    return (
      <PublicPreviewStatus title={copy("Shared post")} message={message}>
        {loadError === "missing" && (
          <Button asChild>
            <Link href="/">{copy("Go home")}</Link>
          </Button>
        )}
        {loadError === "retry" && <Button onClick={() => window.location.reload()}>{copy("Try again")}</Button>}
      </PublicPreviewStatus>
    );
  }
  const { variants, fallback, permission, approved } = data;
  const accounts = variants.map(({ platform, displayName, username, profilePicture }, index) => ({
    id: String(index),
    platform,
    displayName,
    username,
    platformAccountId: platform,
    email: null,
    profilePicture,
  }));
  async function send(kind: "approve" | "comment") {
    setBusy(true);
    setStatus("");
    try {
      const result = await request(token, kind === "approve" ? { kind, revision: data?.revision } : { kind, body });
      if (!result.ok) throw new Error("Preview request failed");
      if (kind === "approve") setData((previous) => previous && { ...previous, approved: true });
      else {
        setBody("");
        setStatus(copy("Comment sent"));
      }
    } catch {
      setStatus(copy("Could not save your response. Reload the post and try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto grid max-w-xl gap-6 px-4 py-10">
      <header>
        <p className="text-sm text-muted-foreground">SimplePost</p>
        <h1 className="text-2xl font-semibold">{copy("Shared post")}</h1>
        {data.name && (
          <p className="break-words">
            {data.name} ·{" "}
            {permission === "view"
              ? copy("Read only")
              : permission === "approve"
                ? copy("Comment and approve")
                : copy("Comment")}
          </p>
        )}
      </header>
      <PlatformPostPreview
        key={token}
        byAccount
        showSavedContentWithoutPreview
        selectedAccounts={accounts}
        message={fallback?.message ?? variants[0]?.message ?? ""}
        media={fallback?.media ?? variants[0]?.media ?? []}
        thread={fallback?.thread ?? variants[0]?.thread}
        accountOverrides={Object.fromEntries(variants.map((variant, index) => [index, variant]))}
        accountOptions={Object.fromEntries(variants.map((variant, index) => [index, variant.options]))}
      />
      {permission !== "view" && (
        <section className="grid gap-3 rounded-xl border bg-card p-4">
          <Textarea
            value={body}
            maxLength={4000}
            aria-label={copy("Add a comment")}
            placeholder={copy("Add a comment…")}
            onChange={(event) => setBody(event.target.value)}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={busy || !body.trim()} onClick={() => void send("comment")}>
              {copy("Comment")}
            </Button>
            {permission === "approve" && (
              <Button disabled={busy || approved} onClick={() => void send("approve")}>
                {approved ? copy("Approved") : copy("Approve")}
              </Button>
            )}
          </div>
          <p role="status" className="text-sm">
            {status}
          </p>
        </section>
      )}
    </main>
  );
}
