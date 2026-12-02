"use client";

import { useState } from "react";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { WorkspaceGeneralFields, workspaceLogoInput } from "@/components/workspaces/appearance";
import { WorkspaceSettingsLayout } from "@/components/workspaces/settings-layout";
import { useWorkspaceIndex } from "@/components/workspaces/switcher";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { json, request } from "@/components/workspaces/types";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function WorkspaceSettingsPage() {
  const { copy } = useUiCopy();
  const { id, requested, pending, data, refresh } = useWorkspaceIndex();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (id) return <TeamScreen key={id} id={id} view="settings" />;
  const personal = !requested && data?.personal;
  return (
    <WorkspaceSettingsLayout
      name={personal ? personal.name : undefined}
      color={personal ? personal.color : undefined}
      sections={[{ id: "general", label: copy("General") }]}>
      {personal ? (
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
                await request(
                  copy,
                  "/api/v1/workspaces",
                  json({
                    action: "personalSettings",
                    name: data.get("name"),
                    color: data.get("color"),
                    logo: await workspaceLogoInput(data, copy),
                  }),
                );
                await refresh();
                toast.success(copy("Workspace settings saved"));
              } catch (error) {
                setError(error instanceof Error ? error.message : copy("Could not save workspace settings."));
              } finally {
                setBusy(false);
              }
            }}>
            <WorkspaceGeneralFields name={personal.name} color={personal.color} logo={personal.logo} allowNone />
            <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
              {error && (
                <p role="alert" className="mr-auto text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" size="sm" disabled={busy}>
                {copy("Save changes")}
              </Button>
            </div>
          </form>
        </Card>
      ) : (
        <p role="status">{pending ? copy("Loading workspace…") : copy("Workspace unavailable.")}</p>
      )}
    </WorkspaceSettingsLayout>
  );
}
