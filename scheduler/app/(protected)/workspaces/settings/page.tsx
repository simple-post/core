"use client";

import { SchedulingSettings } from "@/components/scheduling/scheduling-settings";
import { PersonalWorkspaceSettings } from "@/components/workspaces/personal-settings";
import { WorkspaceSettingsLayout } from "@/components/workspaces/settings-layout";
import { useWorkspaceIndex } from "@/components/workspaces/switcher";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { json, request } from "@/components/workspaces/types";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

export default function WorkspaceSettingsPage() {
  const { copy } = useUiCopy();
  const { id, requested, pending, enabled, data, refresh } = useWorkspaceIndex();
  const bigBang = useFeatures().hasFeature("BIGBANG");
  const readOnly = useWorkspaceReadOnly();
  if (id) return <TeamScreen key={id} id={id} view="settings" />;
  const personal = !requested && data?.personal;
  return (
    <WorkspaceSettingsLayout
      name={personal ? personal.name : undefined}
      color={personal ? personal.color : undefined}
      sections={[
        ...(personal ? [{ id: "general", label: copy("General") }] : []),
        { id: "posting-slots", label: copy("Posting slots") },
        ...(bigBang ? [{ id: "categories", label: copy("Categories") }] : []),
      ]}>
      {personal ? (
        <PersonalWorkspaceSettings
          personal={personal}
          readOnly={readOnly}
          save={async (values) => {
            await request(copy, "/api/v1/workspaces", json({ action: "personalSettings", ...values }));
            await refresh();
          }}
        />
      ) : enabled || pending || requested ? (
        <p role="status">{pending ? copy("Loading workspace…") : copy("Workspace unavailable.")}</p>
      ) : null}
      {!requested && !pending && (
        <div className="mt-5 space-y-5">
          <SchedulingSettings workspaceId={null} canEdit={!readOnly} advanced={bigBang} />
        </div>
      )}
    </WorkspaceSettingsLayout>
  );
}
