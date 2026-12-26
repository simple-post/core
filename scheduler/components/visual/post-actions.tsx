import { CalendarClock, Trash2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export function ScheduleButton({
  isScheduled = false,
  onClick,
  disabled,
}: {
  isScheduled?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  const { copy } = useUiCopy();
  return (
    <Button size="sm" variant={isScheduled ? "default" : "outline"} onClick={onClick} disabled={disabled}>
      <CalendarClock className="h-4 w-4" />
      {isScheduled ? copy("Reschedule") : copy("Schedule")}
    </Button>
  );
}
interface DeletePostProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isDraft: boolean;
  hasMedia?: boolean;
  busy?: boolean;
  onDelete: () => void;
  /** Set for one of several scheduled repeats: how many there are, and how to delete them together. */
  series?: { total: number; onDeleteAll: () => void };
}

export function DeletePostAction(props: DeletePostProps) {
  const { copy } = useUiCopy();
  return (
    <>
      {" "}
      <span className="mx-1 h-4 w-px bg-border" />
      <Button
        variant="ghost"
        size="sm"
        className="h-9 w-9 p-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => props.onOpenChange(true)}>
        <Trash2 className="h-4 w-4" />
        <span className="sr-only">{copy("Delete post")}</span>
      </Button>{" "}
      <DeletePostDialog {...props} />
    </>
  );
}

export function DeletePostDialog({
  open,
  onOpenChange,
  isDraft,
  hasMedia = false,
  busy = false,
  onDelete,
  series,
}: DeletePostProps) {
  const { copy } = useUiCopy();
  const destructive = "bg-destructive text-destructive-foreground hover:bg-destructive/90";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy("Delete Post?")}</AlertDialogTitle>
          <AlertDialogDescription>
            {isDraft
              ? hasMedia
                ? copy("This permanently deletes the draft and any media that no other post uses. It can't be undone.")
                : copy("This will permanently delete this draft. This action cannot be undone.")
              : hasMedia
                ? copy("This permanently deletes the post and any media that no other post uses. It can't be undone.")
                : copy("This will permanently delete this post. This action cannot be undone.")}
            {series && (
              <span className="mt-2 block">
                {copy("It is one of {{count, number}} scheduled repeats.", { count: series.total })}
              </span>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-wrap">
          <AlertDialogCancel disabled={busy}>{copy("Cancel")}</AlertDialogCancel>
          {series && (
            <AlertDialogAction onClick={series.onDeleteAll} disabled={busy} className={destructive}>
              {copy("Delete all {{count, number}}", { count: series.total })}
            </AlertDialogAction>
          )}
          <AlertDialogAction onClick={onDelete} disabled={busy} className={destructive}>
            {busy ? copy("Deleting...") : series ? copy("Delete only this one") : copy("Delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
