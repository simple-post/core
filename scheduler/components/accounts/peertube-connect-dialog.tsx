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

export function PeerTubeConnectDialog({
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
      const response = await fetch(`/api/connect/peertube${workspace}`, {
        redirect: "error",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceUrl: data.get("instanceUrl"),
          refreshToken: data.get("refreshToken"),
          channelName: data.get("channelName"),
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
          <DialogTitle>{t("connectNamedPlatform", { platform: "PeerTube" })}</DialogTitle>
          <DialogDescription>
            {t("peertubeSetup")}{" "}
            <a
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
              href="https://docs.joinpeertube.org/api/rest-getting-started">
              PeerTube API
            </a>
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void connect(new FormData(event.currentTarget));
          }}>
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>{t("peertubeFailed")}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label htmlFor="peertube-server">{t("instanceUrl")}</Label>
            <Input
              dir="ltr"
              id="peertube-server"
              type="url"
              name="instanceUrl"
              required
              maxLength={512}
              placeholder="https://video.example.org"
              disabled={pending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="peertube-channel">{t("peertubeChannel")}</Label>
            <Input
              required
              id="peertube-channel"
              dir="ltr"
              name="channelName"
              maxLength={120}
              disabled={pending}
              placeholder="studio"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="peertube-token">{t("peertubeToken")}</Label>
            <Input
              dir="ltr"
              id="peertube-token"
              type="password"
              autoComplete="off"
              name="refreshToken"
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
