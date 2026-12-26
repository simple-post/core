"use client";

import { useState } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StickyNote } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

type Note = { body: string; version: string | null };

export function PostNote({
  postId,
  workspaceId,
  readOnly,
}: {
  postId: string;
  workspaceId?: string;
  readOnly: boolean;
}) {
  const { copy } = useUiCopy();
  const client = useQueryClient();
  const url =
    `/api/dashboard/posts/${encodeURIComponent(postId)}/note` +
    (workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "");
  const queryKey = ["post-note", url];
  const note = useQuery<Note>({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("Note unavailable");
      return response.json();
    },
  });
  const [draft, setDraft] = useState<Note>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const title = workspaceId ? copy("Team note") : copy("Private note");
  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (result.status === 409) {
        setError(copy("The note changed. Copy your edits before canceling to see the latest version."));
        await note.refetch();
        return;
      }
      if (!result.ok) throw new Error("Note save failed");
      const saved: Note = await result.json();
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, saved);
      setDraft(undefined);
    } catch {
      setError(copy("Could not save the note. Try again."));
    } finally {
      setSaving(false);
    }
  }
  if (readOnly && !note.data?.body) return null;
  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <StickyNote className="size-4" />
          {title}
        </h3>
        {!readOnly && !draft && note.data && (
          <Button type="button" size="sm" variant="outline" onClick={() => setDraft(note.data)}>
            {note.data.body ? copy("Edit note") : copy("Add note")}
          </Button>
        )}
      </div>
      {note.isError && (
        <Button type="button" variant="outline" onClick={() => void note.refetch()}>
          {copy("Retry loading note")}
        </Button>
      )}
      {draft && !readOnly ? (
        <>
          <Textarea
            aria-label={title}
            autoFocus
            rows={4}
            maxLength={4000}
            dir="auto"
            value={draft.body}
            disabled={saving}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            {workspaceId ? copy("Only workspace members can see this note.") : copy("Only you can see this note.")}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                setDraft(undefined);
                setError("");
              }}>
              {copy("Cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                saving || (!draft.body.trim() && !draft.version) || (!!error && note.data?.version !== draft.version)
              }
              onClick={() => void save()}>
              {draft.body.trim() || !draft.version ? copy("Save note") : copy("Remove note")}
            </Button>
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap wrap-anywhere text-sm" dir="auto">
          {note.data?.body}
        </p>
      )}
    </section>
  );
}
