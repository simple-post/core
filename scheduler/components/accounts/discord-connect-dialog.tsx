"use client";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";

export function DiscordConnectDialog({
  workspaceId,
  reconnectAccountId,
  handoffToken,
  onClose,
  onConnected,
}: {
  workspaceId?: string | null;
  reconnectAccountId?: string;
  handoffToken?: string;
  onClose: () => void;
  onConnected: () => void;
}) {
  const { t } = useUiTranslation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<"managed" | "manual" | "error">();
  useEffect(() => {
    const controller = new AbortController();
    async function lookup() {
      try {
        const response = await fetch("/api/connect/discord?intent=mode", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = response.ok ? await response.json() : null;
        if (!controller.signal.aborted)
          setMode(data?.mode === "manual" || data?.mode === "managed" ? data.mode : "error");
      } catch {
        if (!controller.signal.aborted) setMode("error");
      }
    }
    void lookup();
    return () => controller.abort();
  }, []);
  if (mode !== "manual") {
    const query = new URLSearchParams({ intent: "install" });
    if (workspaceId) query.set("workspace", workspaceId);
    if (handoffToken) query.set("handoffToken", handoffToken);
    if (reconnectAccountId) query.set("reconnectAccountId", reconnectAccountId);
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("connectNamedPlatform", { platform: "Discord" })}</DialogTitle>
            <DialogDescription>
              {mode === "managed" ? t("discordInstall") : mode === "error" ? t("connectAccountsFailed") : t("loading")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("cancel")}
            </Button>
            {mode === "managed" && (
              <Button asChild>
                <a href={"/api/connect/discord?" + query.toString()}>{t("continue")} · Discord</a>
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectNamedPlatform", { platform: "Discord" })}</DialogTitle>
          <DialogDescription>
            {t("platformPostTelegram")}{" "}
            <a
              className="underline"
              href="https://discord.com/developers/applications"
              target="_blank"
              rel="noopener noreferrer">
              Discord · {t("docs")}
            </a>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            const data = new FormData(event.currentTarget);
            const query = workspaceId ? "?workspace=" + encodeURIComponent(workspaceId) : "";
            setPending(true);
            setFailed(false);
            try {
              const response = await fetch("/api/connect/discord" + query, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  channelId: String(data.get("channelId") ?? "").trim(),
                  botToken: String(data.get("botToken") ?? "").trim(),
                  handoffToken,
                }),
              });
              const result = response.ok ? await response.json() : null;
              if (result?.success) {
                onConnected();
                return;
              }
              setFailed(true);
            } catch {
              setFailed(true);
            } finally {
              setPending(false);
            }
          }}>
          <div className="space-y-2">
            <Label htmlFor="discord-channelId">{t("discordChannelId")}</Label>
            <Input
              autoComplete="off"
              id="discord-channelId"
              required
              name="channelId"
              type="text"
              placeholder="123456789012345678"
              pattern="[0-9]{15,20}"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="discord-botToken">{t("botToken")}</Label>
            <Input autoComplete="off" id="discord-botToken" required name="botToken" type="password" placeholder="" />
          </div>

          {failed && (
            <p className="text-sm text-destructive" role="alert">
              {t("connectAccountsFailed")}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button disabled={pending} type="submit">
              {pending ? t("connecting") : t("connect")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
