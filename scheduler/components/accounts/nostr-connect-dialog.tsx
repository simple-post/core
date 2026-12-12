"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";

export function NostrConnectDialog({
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
          <DialogTitle>{t("connectNamedPlatform", { platform: "Nostr" })}</DialogTitle>
          <DialogDescription>
            {t("nostrDestination")}{" "}
            <a
              className="underline"
              href="https://github.com/nostr-protocol/nips/blob/master/46.md"
              target="_blank"
              rel="noopener noreferrer">
              Nostr · {t("docs")}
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
              const response = await fetch("/api/connect/nostr" + query, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  relays: String(data.get("relays") ?? "")
                    .split(",")
                    .map((relay) => relay.trim()),
                  socialOnly: data.has("socialOnly"),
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
            <Label htmlFor="nostr-relays">{t("nostrRelays")}</Label>
            <Input
              required
              id="nostr-relays"
              name="relays"
              dir="ltr"
              autoComplete="off"
              maxLength={1538}
              placeholder="wss://relay.example, wss://another.example"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="nostr-key">{t("nostrKey")}</Label>
            <Input
              required
              id="nostr-key"
              autoComplete="off"
              name="accessToken"
              type="password"
              dir="ltr"
              maxLength={4096}
              placeholder="bunker://…"
            />
          </div>
          <Label className="flex items-start gap-2 leading-normal">
            <input required type="checkbox" name="socialOnly" className="mt-1" />
            {t("nostrConfirm")}
          </Label>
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
