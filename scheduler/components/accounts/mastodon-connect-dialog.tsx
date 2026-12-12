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

export function MastodonConnectDialog({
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
      const response = await fetch(`/api/connect/mastodon${workspace}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceUrl: data.get("instanceUrl"),
          accessToken: data.get("accessToken"),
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
          <DialogTitle>{t("connectNamedPlatform", { platform: "Mastodon" })}</DialogTitle>
          <DialogDescription>{t("mastodonSetup", { path: "/settings/applications" })}</DialogDescription>
          <code dir="ltr" className="text-xs break-words">
            read:accounts read:statuses write:statuses write:media write:favourites
          </code>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void connect(new FormData(event.currentTarget));
          }}>
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>{t("mastodonFailed")}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label htmlFor="mastodon-server">{t("instanceUrl")}</Label>
            <Input
              dir="ltr"
              id="mastodon-server"
              type="url"
              name="instanceUrl"
              required
              maxLength={512}
              placeholder="https://mastodon.social"
              disabled={pending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="mastodon-token">{t("mastodonToken")}</Label>
            <Input
              dir="ltr"
              id="mastodon-token"
              type="password"
              autoComplete="off"
              name="accessToken"
              required
              maxLength={2048}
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
