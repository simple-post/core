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

export function SteemConnectDialog({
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
    setPending(true);
    setFailed(false);
    try {
      const workspace = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
      const response = await fetch(`/api/connect/steem${workspace}`, {
        redirect: "error",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: data.get("username"),
          postingKey: data.get("postingKey"),
          handoffToken,
        }),
      });
      if (!response.ok) {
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
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectNamedPlatform", { platform: "Steem" })}</DialogTitle>
          <DialogDescription>{t("steemSetup")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void connect(new FormData(event.currentTarget));
          }}>
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>{t("steemFailed")}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label htmlFor="steem-name">{t("steemUsername")}</Label>
            <Input
              required
              id="steem-name"
              dir="ltr"
              name="username"
              minLength={3}
              maxLength={16}
              disabled={pending}
              placeholder="studio"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="steem-token">{t("steemToken")}</Label>
            <Input
              dir="ltr"
              id="steem-token"
              type="password"
              autoComplete="new-password"
              name="postingKey"
              required
              minLength={51}
              maxLength={51}
              autoCapitalize="none"
              spellCheck={false}
              disabled={pending}
            />
          </div>
          <div className="flex gap-3">
            <Button type="button" className="flex-1" variant="outline" onClick={onClose} disabled={pending}>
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
