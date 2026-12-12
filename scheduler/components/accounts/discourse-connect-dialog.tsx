"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";

export function DiscourseConnectDialog({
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
          <DialogTitle>{t("connectNamedPlatform", { platform: "Discourse" })}</DialogTitle>
          <DialogDescription>
            {t("instanceUrl") + " · Api-Username · Api-Key"}{" "}
            <a
              className="underline"
              href="https://meta.discourse.org/t/create-and-configure-an-api-key/230124"
              target="_blank"
              rel="noopener noreferrer">
              Discourse · {t("docs")}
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
              const response = await fetch("/api/connect/discourse" + query, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  instanceUrl: String(data.get("instanceUrl") ?? "").trim(),
                  username: String(data.get("username") ?? "").trim(),
                  categoryId: Number(data.get("categoryId")),
                  apiKey: String(data.get("apiKey") ?? "").trim(),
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
            <Label htmlFor="discourse-instanceUrl">{t("instanceUrl")}</Label>
            <Input
              autoComplete="off"
              id="discourse-instanceUrl"
              required
              name="instanceUrl"
              type="url"
              placeholder="https://forum.example.com"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="discourse-username">{t("user")}</Label>
            <Input autoComplete="off" id="discourse-username" required name="username" type="text" placeholder="" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="discourse-categoryId">{t("discourseCategoryId")}</Label>
            <Input
              autoComplete="off"
              id="discourse-categoryId"
              required
              name="categoryId"
              type="number"
              placeholder=""
              min={1}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="discourse-apiKey">{t("apiKey")}</Label>
            <Input autoComplete="off" id="discourse-apiKey" required name="apiKey" type="password" placeholder="" />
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
