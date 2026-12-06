"use client";

import { useState } from "react";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { WorkspaceGeneralFields, workspaceLogoInput } from "./appearance";

import type { WorkspaceIndex } from "./types";

export function PersonalWorkspaceSettings({
  personal,
  save,
  readOnly = false,
}: {
  personal: WorkspaceIndex["personal"];
  save: (values: { name: string; color: string; logo?: string | null }) => Promise<void>;
  readOnly?: boolean;
}) {
  const { copy } = useUiCopy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Card id="general" className="scroll-mt-28 gap-5 px-5 sm:px-6 lg:scroll-mt-20">
      <div>
        <h2 className="text-lg font-semibold">{copy("General")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {copy("Choose how your personal workspace appears in the switcher and navigation bar.")}
        </p>
      </div>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          setBusy(true);
          setError("");
          try {
            await save({
              name: String(data.get("name")),
              color: String(data.get("color")),
              logo: await workspaceLogoInput(data, copy),
            });
            toast.success(copy("Workspace settings saved"));
          } catch (error) {
            setError(error instanceof Error ? error.message : copy("Could not save workspace settings."));
          } finally {
            setBusy(false);
          }
        }}>
        <fieldset disabled={busy || readOnly}>
          <WorkspaceGeneralFields name={personal.name} color={personal.color} logo={personal.logo} allowNone />
        </fieldset>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
          {error && (
            <p role="alert" className="mr-auto text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" size="sm" disabled={busy || readOnly}>
            {copy("Save changes")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
