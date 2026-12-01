"use client";
import type { ReactNode } from "react";

import { useRouter } from "next/navigation";

import { Link2 } from "lucide-react";


import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
export function ConnectionDialog({
  title,
  description,
  children,
  actions,
}: {
  title: string;
  description: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  const { copy } = useUiCopy();
  const router = useRouter();
  const close = () => router.replace("/settings", { scroll: false });
  const body = (
    <>
      {children}
      <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:flex-wrap sm:justify-end">
        {actions}
        <Button type="button" variant="ghost" onClick={close}>
          {copy("Back to settings")}
        </Button>
      </div>
    </>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pe-6">
            <Link2 className="size-5 text-primary" aria-hidden="true" />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
