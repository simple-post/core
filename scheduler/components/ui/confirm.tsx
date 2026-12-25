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

type Confirm = (message: string, onConfirm: () => void) => void;

const ConfirmContext = createContext<Confirm>((message, onConfirm) => {
  if (window.confirm(message)) onConfirm();
});

/** Runs an action once the user agrees. Uses the browser's own dialog unless a ConfirmProvider is present. */
export const useConfirm = () => useContext(ConfirmContext);

/** Asks in the page, for sandboxed frames where `window.confirm` is blocked (the MCP App). */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { copy } = useUiCopy();
  const [request, setRequest] = useState<{ message: string; onConfirm: () => void } | null>(null);
  const [confirm] = useState<Confirm>(
    () => (message: string, onConfirm: () => void) => setRequest({ message, onConfirm }),
  );
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog open={request !== null} onOpenChange={(open) => !open && setRequest(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy("Confirm")}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">{request?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{copy("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => request?.onConfirm()}>{copy("Confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}
