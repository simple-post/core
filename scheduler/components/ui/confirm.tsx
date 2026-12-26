"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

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
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface ConfirmLabels {
  title?: string;
  /** Names the action on its button, e.g. "Move to draft". */
  action?: string;
  cancel?: string;
}
type Confirm = (message: string, onConfirm: () => void, labels?: ConfirmLabels) => void;

const ConfirmContext = createContext<Confirm>((message, onConfirm) => {
  if (window.confirm(message)) onConfirm();
});

/** Runs an action once the user agrees. Uses the browser's own dialog unless a ConfirmProvider is present. */
export const useConfirm = () => useContext(ConfirmContext);

/** Asks in the page. Sandboxed frames such as the MCP App block `window.confirm`. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { copy } = useUiCopy();
  const [request, setRequest] = useState<({ message: string; onConfirm: () => void } & ConfirmLabels) | null>(null);
  const [open, setOpen] = useState(false);
  const [confirm] = useState<Confirm>(() => (message: string, onConfirm: () => void, labels?: ConfirmLabels) => {
    setRequest({ message, onConfirm, ...labels });
    setOpen(true);
  });
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {/* The request stays set while the dialog fades out, so its text does not disappear first. */}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{request?.title ?? copy("Confirm")}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">{request?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{request?.cancel ?? copy("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => request?.onConfirm()}>
              {request?.action ?? copy("Confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}
