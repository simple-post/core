"use client";

import { useEffect, useRef, useState } from "react";

import { useSearchParams, useRouter } from "next/navigation";

import { usePostDraft } from "@/components/post-draft-context";
import { Button } from "@/components/ui/button";
import { UiCopy } from "@/components/ui-copy";
import { trackOnce } from "@/lib/analytics/plausible";
import { getAccountDisplayName, getPlatformName, isSocialPlatformEnabled } from "@/lib/config";
import { oauthErrorKey } from "@/lib/oauth/error-messages";
import { useUiTranslation } from "@/lib/i18n/client";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { PREVIEW_KEY, type PreviewHandoff } from "@/lib/preview/handoff";
import { requestPreviewSetup, previewOwner, loadPreview, recordPreviewStep } from "@/lib/preview/recovery";
import type { ConnectedAccount } from "@/types";

export function PreviewImport({
  userId,
  accounts = [],
  loading = false,
}: {
  userId?: string;
  accounts?: ConnectedAccount[];
  loading?: boolean;
}) {
  const { t } = useUiTranslation();
  const { copy } = useUiCopy();
  const params = useSearchParams();
  const router = useRouter();
  const id = params.get("preview");
  const draft = usePostDraft();
  const owner = userId ? previewOwner(userId, draft.workspaceId) : null;
  const [failedSave, setFailedSave] = useState(false);
  const [preview, setPreview] = useState<PreviewHandoff | null>(null);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [replace, setReplace] = useState(false);
  const [imported, setImported] = useState(false);
  const importing = useRef(false);
  const restoredPlatform = draft.preview?.id === id ? draft.preview?.platform : undefined;

  const result = params.get("connection");
  const connectionError = result === "cancelled" ? params.get("connectionError") : null;
  const [loadedFor, setLoadedFor] = useState("");
  const key = JSON.stringify([id, owner]);
  useEffect(() => {
    importing.current = false;
    setPreview(null);
    setError("");
    setIndex(0);
    setReplace(false);
    setImported(false);
    if (!id || !owner || !draft.isHydrated) return;
    setLoadedFor(key);
    setFailedSave(false);
    try {
      const transfer = loadPreview(id, owner);
      const selected = Math.max(
        0,
        transfer.variants.findIndex((v) => v.platform === restoredPlatform),
      );
      setIndex(selected);
      setPreview(transfer);
      recordPreviewStep(id, transfer, "retrieved", selected);
      if (result === "returned" || result === "cancelled") recordPreviewStep(id, transfer, result, selected);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Preview could not be loaded.");
    }
  }, [id, owner, key, draft.isHydrated, result, restoredPlatform]);
  if (!id || !owner || loadedFor !== key) return null;
  const version = preview?.variants[index];
  const platform = version?.platform ?? "";
  const matches = accounts.filter(
    (account) => !account.previewOnly && (account.platform === "twitter" ? "x" : account.platform) === platform,
  );
  const needsSetup = !!version && isSocialPlatformEnabled(platform) && matches.length === 0;
  const active = imported || (!!restoredPlatform && restoredPlatform === platform);
  function connect() {
    if (!id || !preview || !owner) return;
    try {
      loadPreview(id, owner);
      const target = new URLSearchParams({ preview: id });
      if (draft.workspaceId) target.set("workspace", draft.workspaceId);
      const returnTo = "/schedule?" + target;
      const params = new URLSearchParams({ onboarding: "connect", returnTo, platform });
      if (draft.workspaceId) params.set("workspace", draft.workspaceId);
      try {
        requestPreviewSetup(returnTo, platform, owner);
      } catch {
        setFailedSave(true);
        return;
      }
      recordPreviewStep(id, preview, "connecting", index);
      router.push("/accounts?" + params);
    } catch {
      setError("This preview has expired. Open it again from the preview tool.");
    }
  }
  function apply() {
    if (importing.current || !version || !preview || !owner || !id) return;
    try {
      const fresh = loadPreview(id, owner);
      if (JSON.stringify(fresh) !== JSON.stringify(preview)) throw new Error("Invalid preview");
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Invalid preview");
      return;
    }
    importing.current = true;
    if (!draft.applyPreview(id, platform, version.message, version.thread)) {
      importing.current = false;
      setFailedSave(true);
      recordPreviewStep(id, preview, "save_failed", index);
      return;
    }
    setFailedSave(false);
    setImported(true);
    setReplace(false);
    recordPreviewStep(id, preview, "applied", index);
    trackOnce(
      "preview:" + id,
      "Preview Draft Imported",
      {
        platform,
        arm: preview.arm ?? "off",
        placement: preview.placement ?? "unknown",
        source: preview.source ?? "post-preview",
        draft_origin: preview.draftOrigin ?? "unknown",
      },
      true,
    );
    if (needsSetup && preview.variants.length === 1) connect();
  }
  const close = () => {
    try {
      localStorage.removeItem(`${PREVIEW_KEY}${id}`);
    } catch {
      /* Expiry still applies. */
    }
    const remaining = new URLSearchParams(params.toString());
    remaining.delete("preview");
    remaining.delete("connection");
    remaining.delete("connectionError");
    router.replace(`/schedule${remaining.size > 0 ? `?${remaining}` : ""}`, { scroll: false });
  };
  return (
    <section className="mb-6 rounded-xl border border-primary/40 bg-card p-5" aria-labelledby="preview-import-title">
      <h2 id="preview-import-title" className="font-semibold">
        {copy("Your preview draft is ready")}{" "}
      </h2>
      {connectionError !== null && !error && (
        <p role="alert" className="my-3 text-sm text-destructive">
          {t(oauthErrorKey(connectionError) ?? "accountConnectInterrupted")}
        </p>
      )}
      {error ? (
        <p role="alert" className="my-3">
          {previewError(error, copy)}
        </p>
      ) : (
        preview && (
          <>
            {preview.variants.length > 1 && (
              <>
                <p className="my-3 text-sm text-muted-foreground">
                  {copy(
                    "Choose a platform version to bring into the composer. All versions stay available here for 24 hours. Nothing is published until you review and submit it.",
                  )}{" "}
                </p>
                <label className="text-sm">
                  {copy("Platform version")}{" "}
                  <select
                    className="ms-2 rounded border bg-background p-2"
                    value={index}
                    onChange={(event) => {
                      importing.current = false;
                      setIndex(Number(event.target.value));
                      setReplace(false);
                      setImported(false);
                    }}>
                    {preview.variants.map((variant, i) => (
                      <option key={variant.platform} value={i}>
                        {getPlatformName(variant.platform)}
                        {isSocialPlatformEnabled(variant.platform) ? "" : copy(" (unavailable on this installation)")}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {!active && (
              <div className="my-3 max-h-52 overflow-auto whitespace-pre-wrap break-words text-sm">
                {[preview.variants[index].message, ...preview.variants[index].thread].map((text, i) => (
                  <p className="mb-2" key={i}>
                    {text}
                  </p>
                ))}
              </div>
            )}
            {failedSave && (
              <div role="alert">
                <p>{copy("Draft is not being saved")}</p>
                <textarea
                  readOnly
                  aria-label={t("copy")}
                  onFocus={(e) => e.currentTarget.select()}
                  value={[preview.variants[index].message, ...preview.variants[index].thread].join("\n\n")}
                />
              </div>
            )}
            {!isSocialPlatformEnabled(preview.variants[index].platform) && (
              <p role="status" className="my-3 text-sm">
                {copy(
                  "This network is unavailable on this installation. You can still import its text as a draft and adapt it for a supported connected account.",
                )}{" "}
              </p>
            )}
            {preview.variants[index].thread.length > 0 && (
              <p className="my-3 text-sm">
                <UiCopy
                  source="This version contains <part1></part1> posts. Threads support up to 25 posts on paid plans and 20 during the trial. Review every segment and select a network that supports threads."
                  components={{ part1: <>{preview.variants[index].thread.length + 1}</> }}
                />
              </p>
            )}
            {preview.hasMedia && (
              <p className="my-3 text-sm">
                {copy(
                  "Upload your media again below. Images and videos stay in the preview tool and are not transferred.",
                )}{" "}
              </p>
            )}
            <p className="my-3 text-sm">
              {copy(
                "Choose the matching connected accounts in the composer after importing. Check that your selected platform is available for publishing.",
              )}{" "}
            </p>
            {!active && draft.hasDraftContent && (
              <label className="my-3 flex gap-2 text-sm">
                <UiCopy
                  source="<part1></part1>Replace my current unsaved composer draft"
                  components={{
                    part1: (
                      <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
                    ),
                  }}
                />
              </label>
            )}
            <div className="mt-4">
              {active ? (
                needsSetup && !loading ? (
                  <Button type="button" onClick={connect}>
                    {t("connectNamedPlatform", { platform: getPlatformName(platform) })}
                  </Button>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {matches.map((account) => (
                      <Button
                        type="button"
                        variant="outline"
                        key={account.id}
                        aria-pressed={draft.selectedAccountIds.includes(account.id)}
                        onClick={() =>
                          draft.setSelectedAccountIds(
                            draft.selectedAccountIds.includes(account.id)
                              ? draft.selectedAccountIds.filter((id) => id !== account.id)
                              : [...draft.selectedAccountIds, account.id],
                          )
                        }>
                        {getPlatformName(platform)} · {getAccountDisplayName(account)}{" "}
                        {draft.selectedAccountIds.includes(account.id) && "✓"}
                      </Button>
                    ))}
                    {matches.some((a) => draft.selectedAccountIds.includes(a.id)) && (
                      <Button
                        type="button"
                        onClick={() => {
                          draft.setPostingMode("schedule");
                          requestAnimationFrame(() => document.querySelector<HTMLElement>("#composer-time")?.focus());
                        }}>
                        {copy("Choose a time")}
                      </Button>
                    )}
                  </div>
                )
              ) : (
                <Button
                  type="button"
                  disabled={loading || !draft.isHydrated || (draft.hasDraftContent && !replace)}
                  onClick={apply}>
                  {needsSetup && preview.variants.length === 1
                    ? copy("Use this draft and connect {{platform}}", { platform: getPlatformName(platform) })
                    : copy("Use this draft")}
                </Button>
              )}
            </div>
            {active && draft.postingMode === "draft" && (
              <p role="status" className="mt-3 text-sm">
                {copy(
                  "Text and thread imported. Select your accounts, add media, and review before scheduling. The composer is set to save as draft.",
                )}{" "}
              </p>
            )}
          </>
        )
      )}
      <Button type="button" variant="ghost" className="mt-3" onClick={close}>
        {copy("Dismiss preview transfer")}{" "}
      </Button>
    </section>
  );
}

function previewError(error: string, copy: SourceCopy): string {
  switch (error) {
    case "Preview not found. Reopen it from the preview tool in this browser.": {
      return copy("Preview not found. Reopen it from the preview tool in this browser.");
    }
    case "Preview could not be loaded.": {
      return copy("Preview could not be loaded.");
    }
    case "Invalid preview": {
      return copy("Invalid preview");
    }
    case "Preview is too large": {
      return copy("Preview is too large");
    }
    case "Invalid preview link": {
      return copy("Invalid preview link");
    }
    case "This preview has expired. Open it again from the preview tool.": {
      return copy("This preview has expired. Open it again from the preview tool.");
    }
    default: {
      return copy("Preview could not be loaded.");
    }
  }
}
