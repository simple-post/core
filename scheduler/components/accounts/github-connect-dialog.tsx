"use client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUiTranslation } from "@/lib/i18n/client";
export function GitHubConnectDialog({
  workspaceId,
  handoffToken,
  onClose,
  reconnectAccountId,
}: {
  workspaceId?: string | null;
  handoffToken?: string;
  onClose: () => void;
  reconnectAccountId?: string;
}) {
  const { t } = useUiTranslation();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectNamedPlatform", { platform: "GitHub Discussions" })}</DialogTitle>
          <DialogDescription>
            {t("githubDestination")}{" "}
            <a
              className="underline"
              target="_blank"
              rel="noopener noreferrer"
              href="https://docs.github.com/en/discussions">
              {t("docs")}
            </a>
          </DialogDescription>
        </DialogHeader>
        <form action="/api/connect/github" method="get" className="space-y-4">
          {workspaceId && <input type="hidden" name="workspace" value={workspaceId} />}
          {handoffToken && <input type="hidden" name="handoffToken" value={handoffToken} />}
          {reconnectAccountId && <input type="hidden" name="reconnectAccountId" value={reconnectAccountId} />}
          <div className="space-y-2">
            <Label htmlFor="github-repository">{t("githubRepository")}</Label>
            <Input
              required
              id="github-repository"
              name="repository"
              placeholder="owner/repository"
              maxLength={140}
              pattern="[^/ ]+/[^/ ]+"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="github-category">{t("githubCategory")}</Label>
            <Input
              required
              id="github-category"
              name="category"
              placeholder="announcements"
              maxLength={150}
              pattern="[^/ ]+"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit">{t("connect")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
