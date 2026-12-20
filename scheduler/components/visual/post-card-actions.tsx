"use client";

import { CalendarClock, Edit, MoreHorizontal, Quote, Send, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function PostCardActions({
  status,
  onMoveToDraft,
  onPublish,
  onSchedule,
  onEdit,
  onQuote,
  onDelete,
  publishing,
}: {
  status: string;
  onMoveToDraft?: () => void;
  onPublish?: () => void;
  onSchedule?: () => void;
  onEdit?: () => void;
  onQuote?: () => void;
  onDelete: () => void;
  publishing?: boolean;
}) {
  const { copy } = useUiCopy();
  const draft = status === "draft";
  const scheduled = status === "scheduled";
  const failed = status === "failed";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={copy("Post actions")}
          className="h-8 w-8 shrink-0 p-0"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}>
        {draft && onPublish && (
          <DropdownMenuItem disabled={publishing} onSelect={onPublish}>
            <Send />
            {publishing ? copy("Posting...") : copy("Post Now")}
          </DropdownMenuItem>
        )}
        {(draft || scheduled) && onSchedule && (
          <DropdownMenuItem onSelect={onSchedule}>
            <CalendarClock />
            {scheduled ? copy("Reschedule") : copy("Schedule")}
          </DropdownMenuItem>
        )}
        {scheduled && onMoveToDraft && (
          <DropdownMenuItem onSelect={onMoveToDraft}>
            <Edit />
            {copy("Move to draft")}
          </DropdownMenuItem>
        )}
        {(draft || scheduled || failed) && onEdit && (
          <DropdownMenuItem onSelect={onEdit}>
            <Edit />
            {failed ? copy("Edit and Retry") : copy("Edit")}
          </DropdownMenuItem>
        )}
        {(scheduled || status === "published" || status === "posted") && onQuote && (
          <DropdownMenuItem onSelect={onQuote}>
            <Quote /> {copy("Quote")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 /> {copy("Delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
