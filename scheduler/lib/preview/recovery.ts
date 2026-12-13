import { recoveryReturnPath } from "@/lib/accounts/reconnect-navigation";

import { PREVIEW_KEY, readStoredPreview, type PreviewHandoff } from "./handoff";

export function previewId(input?: string | null): string | null {
  return input && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input) ? input : null;
}

// Reconstruct the path instead of forwarding arbitrary parameters from Accounts.
export function previewReturn(value: string | null | undefined, workspace: string | null) {
  const path = recoveryReturnPath(value);
  if (!path?.startsWith("/schedule?")) return null;
  const params = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  const id = previewId(params.get("preview"));
  if (!id || params.get("workspace") !== workspace) return null;
  const result = new URLSearchParams({ preview: id });
  if (workspace) result.set("workspace", workspace);
  return "/schedule?" + result;
}

export function previewOwner(userId: string, workspace: string | null) {
  return JSON.stringify([userId, workspace]);
}

export function loadPreview(id: string, owner: string) {
  if (!previewId(id)) throw new Error("Invalid preview link");
  const key = PREVIEW_KEY + id;
  const raw = localStorage.getItem(key);
  const missing = "Preview not found. Reopen it from the preview tool in this browser.";
  if (!raw) throw new Error(missing);
  const stored = JSON.parse(raw);
  if (stored.owner !== undefined && stored.owner !== owner) throw new Error(missing);
  const preview = readStoredPreview(raw);
  if (!stored.owner) localStorage.setItem(key, JSON.stringify({ ...stored, owner }));
  return preview;
}

export type PreviewStep =
  | "saved"
  | "failed"
  | "retrieved"
  | "applied"
  | "connecting"
  | "returned"
  | "cancelled"
  | "save_failed";
export function recordPreviewStep(id: string, preview: PreviewHandoff, step: PreviewStep, index: number) {
  if (typeof fetch !== "function") return;
  try {
    if (localStorage.getItem("plausible_ignore") === "true") return;
  } catch {
    /* storage failures are reported without text */
  }
  const variant = preview.variants[index];
  if (!variant) return;
  // Same-origin operational receipt only. Never put this key in an analytics payload.
  void fetch("/api/internal/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    referrerPolicy: "no-referrer",
    keepalive: true,
    body: JSON.stringify({
      id,
      step,
      platform: variant.platform,
      source: preview.source ?? "post-preview",
      arm: preview.arm ?? "off",
      placement: preview.placement ?? "unknown",
      origin: preview.draftOrigin ?? "unknown",
    }),
  }).catch(() => undefined);
}

// A copied URL or the Back button must never start an OAuth flow by itself.
const intentKey = "simplepost:preview-connect";
export function requestPreviewSetup(path: string, platform: string, owner: string) {
  sessionStorage.setItem(intentKey, JSON.stringify({ path, platform, owner, at: Date.now() }));
}
export function consumePreviewSetup(path: string, platform: string, owner: string) {
  try {
    const raw = sessionStorage.getItem(intentKey);
    if (!raw) return false;
    sessionStorage.removeItem(intentKey);
    const intent = JSON.parse(raw);
    if (
      intent.path !== path ||
      intent.platform !== platform ||
      intent.owner !== owner ||
      Date.now() - intent.at > 60_000
    )
      return false;
    const id = new URLSearchParams(path.split("?")[1]).get("preview");
    return !!id && loadPreview(id, owner).variants.some((v) => v.platform === platform);
  } catch {
    return false;
  }
}
