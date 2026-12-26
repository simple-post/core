"use client";
import { useState } from "react";

import { Check, Link2, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

type Share = { id: string; name: string | null; token: string; permission: "view" | "comment" | "approve" };
export function SharePost({ postId, workspaceId, admin }: { postId: string; workspaceId?: string; admin?: boolean }) {
  const { hasFeature } = useFeatures();
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  const [links, setLinks] = useState<Share[]>([]);
  const [name, setName] = useState("");
  const [permission, setPermission] = useState("view");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState("");
  if (!hasFeature("BIGBANG")) return null;
  const labels = { view: copy("Read only"), comment: copy("Comment"), approve: copy("Comment and approve") };
  async function update(
    change?: { listOnly: true } | { recipient: { name: string; permission: string } } | { revokeId: string },
  ) {
    setBusy(true);
    setFailed(false);
    setCopied("");
    try {
      const result = await fetch("/api/v1/post-shares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId, workspaceId, ...change }),
      });
      if (!result.ok) throw new Error("Preview request failed");
      setLinks(await result.json());
      setName("");
      setPermission("view");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setLinks([]);
          void update({ listOnly: true });
        }
      }}>
      <DialogTrigger asChild>
        <Button disabled={busy} type="button" variant="outline" size="sm">
          <Link2 />
          {copy("Share preview")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{copy("Share preview")}</DialogTitle>
          <DialogDescription>
            {copy(
              "Anyone with the link can see the latest version of this post without signing in, until you revoke it.",
            )}
          </DialogDescription>
        </DialogHeader>
        {busy && <p role="status">{copy("Loading…")}</p>}
        {failed && <p role="alert">{copy("Something went wrong")}</p>}
        {links.map((link) => {
          const url = window.location.origin + "/shared-post#" + link.token;
          return (
            <div key={link.id} className="min-w-0 space-y-1">
              <p className="text-sm break-words">
                {link.name && <strong>{link.name} · </strong>}
                {labels[link.permission]}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="min-w-32 flex-1"
                  dir="ltr"
                  readOnly
                  value={url}
                  aria-label={link.name ?? labels.view}
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url);
                      setCopied(link.id);
                    } catch {
                      setFailed(true);
                    }
                  }}>
                  {copied === link.id ? (
                    <>
                      <Check />
                      {copy("Done")}
                    </>
                  ) : (
                    copy("Copy link")
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={copy("Revoke link")}
                  onClick={() => {
                    confirm(
                      copy("People with this link will no longer be able to open the post."),
                      () => void update({ revokeId: link.id }),
                      { title: copy("Revoke this link?"), action: copy("Revoke link") },
                    );
                  }}>
                  <Trash2 />
                  {copy("Revoke link")}
                </Button>
              </div>
            </div>
          );
        })}
        {!busy && !failed && !links.some((link) => !link.name) && (
          <Button variant="outline" onClick={() => void update()}>
            {copy("Create link")}
          </Button>
        )}
        {workspaceId && (
          <form
            className="grid gap-3 border-t pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void update({ recipient: { name: name.trim(), permission } });
            }}>
            <Input
              required
              maxLength={80}
              aria-label={copy("Recipient name")}
              placeholder={copy("Recipient name")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <select
                className="flex-1 rounded-md border bg-background px-2 text-sm"
                aria-label={copy("Choose access")}
                value={permission}
                onChange={(event) => setPermission(event.target.value)}>
                <option value="view">{labels.view}</option>
                <option value="comment">{labels.comment}</option>
                {admin && <option value="approve">{labels.approve}</option>}
              </select>
              <Button disabled={busy || !name.trim()}>{copy("Create link")}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
