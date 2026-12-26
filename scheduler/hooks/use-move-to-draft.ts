"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useConfirm } from "@/components/ui/confirm";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { SocialPost } from "@/types";

export function useMoveToDraft(post?: SocialPost | null) {
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: async ({ id, updatedAt }: { id: string; updatedAt: Date }) => {
      const response = await fetch("/api/v1/posts/" + encodeURIComponent(id) + "/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedUpdatedAt: new Date(updatedAt).toISOString() }),
      });
      const result = await response.json();
      if (!response.ok || result.status !== "draft") throw new Error("Withdrawal not confirmed");
    },
    onSuccess: () => {
      toast.success(copy("Moved to drafts. It will not be published until you schedule it again."));
    },
    onError: () => {
      toast.error(copy("Could not confirm withdrawal. Refresh to check the schedule."));
    },
    onSettled: () => {
      for (const key of ["posts", "posting-slots", "categories"]) void client.invalidateQueries({ queryKey: [key] });
    },
  });
  if (!post || post.workspaceReviewId || post.status !== "scheduled" || !post.updatedAt) return;
  const { id, updatedAt } = post;
  return () => {
    const delivered = Object.values(post.accountResults ?? {})
      .filter((result) => result.success)
      .map((result) => result.platform);
    const confirmation = [
      delivered.length > 0 && copy("Published") + " · " + delivered.join(", "),
      copy("Move this post to drafts? It will not be published until you schedule it again."),
    ]
      .filter(Boolean)
      .join("\n");
    if (!mutation.isPending)
      confirm(confirmation, () => mutation.mutate({ id, updatedAt }), {
        title: copy("Move to draft"),
        action: copy("Move to draft"),
      });
  };
}
