import { useContext, useState } from "react";

import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Pencil } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { useMediaRequest, type Item, type Shelf } from "./client";

export function Description({ item }: { item: Item }) {
  const { copy } = useUiCopy();
  const mediaRequest = useMediaRequest();
  const client = useQueryClient();
  const userId = useContext(MediaContext)?.userId;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const suggestion = item.analysis?.description;
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await mediaRequest<{ description: string | null }>({
        action: "describe",
        assetId: item.id,
        description: draft.trim(),
      });
      // The same photo may be in several albums and in a ranked search.
      // Update the loaded pages without resubmitting a search or a draft.
      const prefix = ["media-library", userId];
      const update = (items: Item[]) =>
        items.map((file) => (file.id === item.id ? { ...file, description: result.description } : file));
      client.setQueriesData<InfiniteData<Shelf | Item[]>>(
        {
          queryKey: prefix,
          predicate: (q) => Array.isArray((q.state.data as InfiniteData<unknown> | undefined)?.pages),
        },
        (current) =>
          current && {
            ...current,
            pages: current.pages.map((page) =>
              Array.isArray(page) ? update(page) : { ...page, items: update(page.items) },
            ),
          },
      );
      setOpen(false);
    } catch (error_) {
      setError(copy((error_ as Error).message));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setDraft(item.description ?? "");
          setError("");
        }
        setOpen(next);
      }}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20">
          <Pencil className="size-3.5" />
          {item.description ? copy("Edit description") : copy("Add description")}
        </button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={!busy}
        onKeyDown={(e) => e.stopPropagation()}
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogTitle>{copy("Photo description")}</DialogTitle>
        <DialogDescription>
          {copy(
            "Used as alt text or an image description when you attach this photo to a new post. Existing posts stay unchanged.",
          )}
        </DialogDescription>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void save();
          }}>
          <textarea
            aria-label={copy("Photo description")}
            className="block min-h-32 w-full resize-y rounded-xl border bg-background p-3 text-base outline-none focus:ring-1 focus:ring-ring sm:text-sm"
            placeholder={copy("Describe what’s happening in this photo")}
            value={draft}
            maxLength={500}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            {suggestion && !draft && suggestion.length <= 500 && (
              <button type="button" className="underline" disabled={busy} onClick={() => setDraft(suggestion)}>
                {copy("Use AI description")}
              </button>
            )}
            <span className="ml-auto font-mono">{draft.length} / 500</span>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              {copy("Cancel")}
            </Button>
            <Button disabled={busy || draft.trim() === (item.description ?? "")} type="submit">
              {busy
                ? copy("Saving…")
                : draft.trim() || !item.description
                  ? copy("Save description")
                  : copy("Remove description")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
