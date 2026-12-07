"use client";

import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import type { Run, Workspace } from "./types";

/** Each member's own review email setting. Unlike the admin settings, every role can change it. */
export function ReviewEmailSettings({ workspace: w, run, busy }: { workspace: Workspace; run: Run; busy: boolean }) {
  const { copy } = useUiCopy();
  return (
    <Card id="notifications" className="mt-5 scroll-mt-28 gap-3 px-5 sm:px-6 lg:scroll-mt-20">
      <h2 className="text-lg font-semibold tracking-tight">{copy("Notifications")}</h2>
      <Label className="items-start gap-3 font-normal">
        <input
          className="mt-0.5 size-4 accent-primary"
          type="checkbox"
          disabled={busy}
          checked={w.member.reviewEmails !== false}
          onChange={(e) => void run({ action: "reviewEmails", enabled: e.target.checked })}
        />
        <span>
          <span className="block text-sm font-medium">{copy("Email me about reviews in this workspace")}</span>
          <span className="block text-xs text-muted-foreground">
            {copy(
              "Approvers hear about submissions. Authors and the workspace owner hear about approvals and change requests. Comments reach the people involved in the post.",
            )}
          </span>
        </span>
      </Label>
    </Card>
  );
}
