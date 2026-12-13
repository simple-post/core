"use client";
import { useId, useState } from "react";

import { Info, Images } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SectionLink as Link } from "@/components/visual/section-link";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
export function PartnerSettingsRow({ peerEmail, pending = false }: { peerEmail?: string; pending?: boolean }) {
  const { copy } = useUiCopy();
  const [info, setInfo] = useState(false);
  const id = useId();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Images className="size-5 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <span className="text-sm font-semibold">Simple Photo</span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-muted-foreground"
                aria-label={copy("About the Simple Photo connection")}
                aria-controls={id}
                aria-expanded={info}
                onClick={() => setInfo(!info)}>
                <Info className="size-4" />
              </Button>
            </div>
            <p className="break-words text-xs text-muted-foreground">
              {peerEmail
                ? copy("Connected · {{email}}", { email: peerEmail })
                : pending
                  ? copy("Connection needs attention")
                  : copy("Choose gallery media when composing a post.")}
            </p>
          </div>
        </div>
        <Button size="sm" variant="outline" asChild>
          <Link replace scroll={false} href="/settings?partner=simplephoto">
            {peerEmail || pending ? copy("Manage connection") : copy("Connect Simple Photo")}
          </Link>
        </Button>
      </div>
      {info && (
        <p id={id} className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          {copy(
            "Approve once to share media and create posts in either app. You can disconnect both accounts here at any time.",
          )}
        </p>
      )}
    </div>
  );
}
