"use client";

import { useState } from "react";

import { useQueryClient } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";
import { queryKeys } from "@/lib/query-client";

export function HiveConnectDialog({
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
  async function connect(data: FormData) {
    if (pending) return;
    const field = (key: string) => String(data.get(key) ?? "").trim();
    setPending(true);
    setFailed(false);
    try {
      const workspace = workspaceId ? "?workspace=" + encodeURIComponent(workspaceId) : "";
      const response = await fetch("/api/connect/hive" + workspace, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: field("username").toLowerCase().replace(/^@/u, ""),
          postingKey: field("postingKey"),
          handoffToken,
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
          <DialogTitle>{t("connectNamedPlatform", { platform: "Hive" })}</DialogTitle>
          <DialogDescription>{t("hiveSetup")}</DialogDescription>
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
              <Label htmlFor="hive-user">{t("user")}</Label>
              <Input
                required
                type="text"
                name="username"
                id="hive-user"
                autoComplete="off"
                maxLength={17}
                placeholder="@username"
                dir="ltr"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="hive-key">{t("hivePostingKey")}</Label>
              <Input
                type="password"
                autoComplete="off"
                name="postingKey"
                id="hive-key"
                pattern="5[1-9A-HJ-NP-Za-km-z]{50}"
                minLength={51}
                maxLength={51}
                required
                dir="ltr"
              />
            </div>
            <p className="text-sm text-muted-foreground">{t("hivePublic")}</p>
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
