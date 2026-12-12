"use client";

import { useState } from "react";

import { useQueryClient } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";
import { queryKeys } from "@/lib/query-client";

export function LemmyConnectDialog({
  workspaceId,
  handoffToken,
  onClose,
  onConnected,
}: {
  workspaceId?: string | null;
  handoffToken?: string;
  onClose: () => void;
  onConnected: () => void;
}) {
  const { t } = useUiTranslation();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tokenMode, setTokenMode] = useState(false);
  async function connect(data: FormData) {
    if (pending) return;
    const field = (key: string) => String(data.get(key) ?? "").trim();
    setPending(true);
    setFailed(false);
    try {
      const workspace = workspaceId ? "?workspace=" + encodeURIComponent(workspaceId) : "";
      const response = await fetch("/api/connect/lemmy" + workspace, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceUrl: field("instanceUrl"),
          community: field("community"),
          handoffToken,
          ...(tokenMode
            ? { accessToken: field("accessToken") }
            : { username: field("username"), password: data.get("password"), totp: field("totp") || undefined }),
        }),
      });
      const result = response.ok ? await response.json() : undefined;
      if (!result?.success) {
        setFailed(true);
        return;
      }
      void client.invalidateQueries({ queryKey: queryKeys.accounts });
      void client.invalidateQueries({ queryKey: queryKeys.onboarding });
      onConnected();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}>
      <DialogContent className="max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("connectNamedPlatform", { platform: "Lemmy" })}</DialogTitle>
          <DialogDescription>{t("lemmySetup")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void connect(new FormData(event.currentTarget));
          }}>
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>{t("connectAccountsFailed")}</AlertDescription>
            </Alert>
          )}
          <fieldset disabled={pending} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="lemmy-origin">{t("instanceUrl")}</Label>
              <Input
                required
                type="url"
                name="instanceUrl"
                id="lemmy-origin"
                maxLength={512}
                placeholder="https://lemmy.ml"
                dir="ltr"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="lemmy-community">{t("lemmyCommunity")}</Label>
              <Input
                required
                type="text"
                name="community"
                id="lemmy-community"
                maxLength={320}
                placeholder="!linux@lemmy.ml"
                dir="ltr"
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="lemmy-token-mode" checked={tokenMode} onCheckedChange={(v) => setTokenMode(v === true)} />
              <Label htmlFor="lemmy-token-mode">{t("lemmyUseToken")}</Label>
            </div>
            {tokenMode ? (
              <div key="token" className="space-y-1">
                <Label htmlFor="lemmy-token">JWT</Label>
                <Input
                  type="password"
                  autoComplete="off"
                  name="accessToken"
                  id="lemmy-token"
                  maxLength={4096}
                  required
                />
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  <Label htmlFor="lemmy-user">{t("user")}</Label>
                  <Input type="text" name="username" id="lemmy-user" autoComplete="off" maxLength={256} required />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="lemmy-password">{t("password")}</Label>
                  <Input
                    type="password"
                    autoComplete="off"
                    name="password"
                    id="lemmy-password"
                    maxLength={1024}
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="lemmy-totp">{t("lemmyTotp")}</Label>
                  <Input
                    name="totp"
                    id="lemmy-totp"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    pattern="[0-9]{6}"
                    dir="ltr"
                  />
                </div>
              </>
            )}
          </fieldset>
          <div className="flex gap-3">
            <Button type="button" className="flex-1" variant="outline" disabled={pending} onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" className="flex-1" disabled={pending}>
              {pending ? t("connecting") : t("connect")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
