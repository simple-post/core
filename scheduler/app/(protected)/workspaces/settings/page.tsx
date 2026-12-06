"use client";

import { PersonalWorkspaceSettings } from "@/components/workspaces/personal-settings";
import { WorkspaceSettingsLayout } from "@/components/workspaces/settings-layout";
import { useWorkspaceIndex } from "@/components/workspaces/switcher";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { json, request } from "@/components/workspaces/types";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function WorkspaceSettingsPage() {
  const { copy } = useUiCopy();
  const { id, requested, pending, data, refresh } = useWorkspaceIndex();
  if (id) return <TeamScreen key={id} id={id} view="settings" />;
  const personal = !requested && data?.personal;
  return (
    <WorkspaceSettingsLayout
      name={personal ? personal.name : undefined}
      color={personal ? personal.color : undefined}
      sections={[{ id: "general", label: copy("General") }]}>
      {personal ? (
        <PersonalWorkspaceSettings
          personal={personal}
          save={async (values) => {
            await request(copy, "/api/v1/workspaces", json({ action: "personalSettings", ...values }));
            await refresh();
          }}
        />
      ) : (
        <p role="status">{pending ? copy("Loading workspace…") : copy("Workspace unavailable.")}</p>
      )}
    </WorkspaceSettingsLayout>
  );
}
