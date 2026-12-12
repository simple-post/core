"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";

export function MatrixConnectDialog({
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
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectNamedPlatform", { platform: "Matrix" })}</DialogTitle>
          <DialogDescription>
            {t("matrixDestination")}{" "}
            <a className="underline" href="https://matrix.org/" target="_blank" rel="noopener noreferrer">
              Matrix · {t("docs")}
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
              const response = await fetch("/api/connect/matrix" + query, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  instanceUrl: String(data.get("instanceUrl") ?? "").trim(),
                  roomId: String(data.get("roomId") ?? "").trim(),
                  accessToken: String(data.get("accessToken") ?? "").trim(),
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
            <Label htmlFor="matrix-instanceUrl">{t("instanceUrl")}</Label>
            <Input
              autoComplete="off"
              id="matrix-instanceUrl"
              required
              name="instanceUrl"
              type="url"
              placeholder="https://matrix.org"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="matrix-roomId">{t("matrixRoomId")}</Label>
            <Input required id="matrix-roomId" name="roomId" placeholder="!abc:matrix.org" autoComplete="off" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="matrix-accessToken">{t("mastodonToken")}</Label>
            <Input autoComplete="off" id="matrix-accessToken" required name="accessToken" type="password" />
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
