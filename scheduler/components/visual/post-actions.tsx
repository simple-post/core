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
export function DeletePostAction({
  open,
  onOpenChange,
  isDraft,
  hasMedia = false,
  busy = false,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isDraft: boolean;
  hasMedia?: boolean;
  busy?: boolean;
  onDelete: () => void;
}) {
  const { copy } = useUiCopy();
  return (
    <>
      {" "}
      <span className="mx-1 h-4 w-px bg-border" />
      <Button
        variant="ghost"
        size="sm"
        className="h-9 w-9 p-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => onOpenChange(true)}>
        <Trash2 className="h-4 w-4" />
        <span className="sr-only">{copy("Delete post")}</span>
      </Button>{" "}
      <AlertDialog open={open} onOpenChange={onOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy("Delete Post?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {isDraft
                ? hasMedia
                  ? copy(
                      "This will permanently delete this draft and all associated media files. This action cannot be undone.",
                    )
                  : copy("This will permanently delete this draft. This action cannot be undone.")
                : hasMedia
                  ? copy(
                      "This will permanently delete this post and all associated media files. This action cannot be undone.",
                    )
                  : copy("This will permanently delete this post. This action cannot be undone.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{copy("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={onDelete}
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {busy ? copy("Deleting...") : copy("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
