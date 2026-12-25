import { useEffect, useMemo, useState, type ContextType } from "react";

import { Feature } from "@prisma/client";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";

import { SchedulingSettings } from "@/components/scheduling/scheduling-settings";
import { InboxTransport, SocialInbox } from "@/components/social-inbox";
import { Button } from "@/components/ui/button";
import { AccountAvatarView } from "@/components/visual/account-avatar";
import { AccountCardActions, AccountCardView } from "@/components/visual/account-card";
import { AccountsSection } from "@/components/visual/accounts-section";
import { getAccountDisplayName, getPlatformName } from "@/components/visual/platforms";
import { SectionLink } from "@/components/visual/section-link";
import { PersonalWorkspaceSettings } from "@/components/workspaces/personal-settings";
import { TeamSettings } from "@/components/workspaces/settings";
import { WorkspaceSettingsView } from "@/components/workspaces/settings-view";
import { WorkspaceSwitcherView } from "@/components/workspaces/switcher-view";
import type { Run, WorkspaceIndex } from "@/components/workspaces/types";
import { useFeatures } from "@/hooks/use-features";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { listAccounts } from "@/lib/mcp/tools/accounts";

import { callTool } from "./host";
import { useTeamWorkspace } from "./team-workspace";

import type { App } from "@modelcontextprotocol/ext-apps";

type SectionProps = { app: App; workspaceId?: string; canManage: boolean };

export function WorkspaceInbox({ app, workspaceId, canManage }: SectionProps) {
  const transport = useMemo<NonNullable<ContextType<typeof InboxTransport>>>(
    () => ({
      list: (input) => callTool(app, "list_inbox_items", { ...input, workspaceId }),
      refresh: (input) => callTool(app, "refresh_inbox", { ...input, workspaceId }),
      reply: (itemId, input) => callTool(app, "reply_to_inbox_item", { ...input, itemId, workspaceId }),
      like: (itemId) => callTool(app, "like_inbox_item", { itemId, workspaceId }),
    }),
    [app, workspaceId],
  );
  return (
    <InboxTransport.Provider value={transport}>
      <SocialInbox embedded workspaceId={workspaceId} canManage={canManage} viewerId="mcp" />
    </InboxTransport.Provider>
  );
}

type TeamConnectionList = {
  accounts: (Awaited<ReturnType<typeof listAccounts>>["accounts"][number] & { reconnectUrl?: string })[];
  connectUrl?: string;
};

export function WorkspaceTeamAccounts({ app, workspaceId, canManage }: SectionProps & { workspaceId: string }) {
  const { t } = useUiTranslation();
  const query = useQuery({
    queryKey: ["mcp-team-accounts", workspaceId],
    queryFn: () => callTool<TeamConnectionList>(app, "get_workspace_connections", { workspaceId }),
  });
  const accounts = query.data?.accounts ?? [];
  const connect = query.data?.connectUrl;
  const showActions = Boolean(connect);

  return (
    <AccountsSection
      platforms={[]}
      showPicker={false}
      onConnect={() => {}}
      action={
        connect ? (
          <Button asChild size="sm">
            <SectionLink href={connect}>
              <ExternalLink size={14} />
              {t("connectAccount")}
            </SectionLink>
          </Button>
        ) : undefined
      }
      loading={query.isPending}
      failed={query.isError}
      onRetry={() => void query.refetch()}
      empty={accounts.length === 0}
      onOpenLink={(url) => void app.openLink({ url })}>
      {accounts.map((account) => (
        <AccountCardView
          key={account.accountId}
          avatar={<AccountAvatarView src={account.profilePicture ?? null} platform={account.platform} />}
          name={getAccountDisplayName({
            ...account,
            email: null,
            platformAccountId: getPlatformName(account.platform),
          })}
          platform={account.platform}
          credentialStatus={account.credentialStatus}
          onOpenHelp={(url) => void app.openLink({ url })}
          actions={
            showActions &&
            connect && (
              <AccountCardActions
                reconnect={account.reconnectUrl ? () => void app.openLink({ url: account.reconnectUrl! }) : undefined}
                disconnect={
                  canManage
                    ? () => {
                        const link = new URL(connect);
                        link.searchParams.delete("onboarding");
                        link.searchParams.set("disconnect", account.accountId);
                        void app.openLink({ url: link.href });
                      }
                    : undefined
                }
              />
            )
          }
        />
      ))}
    </AccountsSection>
  );
}

const workspaceIndexKey = ["mcp-workspaces"];
function useMcpWorkspaceIndex(app: App) {
  return useQuery({
    queryKey: workspaceIndexKey,
    queryFn: () => callTool<WorkspaceIndex>(app, "list_workspaces", { includeLogos: true }),
  });
}

export function WidgetWorkspaceSwitcher({
  app,
  brandLogo,
  workspaceId,
  canCollaborate,
  onSwitch,
  onCreated,
}: {
  app: App;
  brandLogo: string;
  workspaceId?: string;
  canCollaborate: boolean;
  onSwitch: (id?: string) => Promise<unknown>;
  onCreated: (id: string) => Promise<unknown>;
}) {
  const index = useMcpWorkspaceIndex(app);
  const { copy } = useUiCopy();
  if (!index.data) {
    return index.isError ? (
      <Button variant="ghost" size="sm" onClick={() => void index.refetch()}>
        {copy("Reload workspace")}
      </Button>
    ) : (
      <p role="status">{copy("Loading workspace…")}</p>
    );
  }
  return (
    <WorkspaceSwitcherView
      id={workspaceId}
      data={index.data}
      brandLogo={brandLogo}
      onSelect={(id) => void onSwitch(id)}
      onSubmit={
        canCollaborate
          ? async (command) => {
              const { id } = await callTool<{ id: string }>(app, "manage_workspaces", { command });
              await index.refetch();
              await onCreated(id);
            }
          : undefined
      }
    />
  );
}

export function ScopedWorkspaceSettings({
  app,
  workspaceId,
  canCollaborate,
  anchor,
  onBack,
  onLeave,
}: {
  app: App;
  workspaceId?: string;
  canCollaborate: boolean;
  /** Section to scroll to, from a link such as /workspaces/settings#posting-slots. */
  anchor?: string;
  onBack: () => void;
  onLeave: () => Promise<unknown>;
}) {
  const { copy } = useUiCopy();
  const index = useMcpWorkspaceIndex(app);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useTeamWorkspace(app, workspaceId);
  const workspace = workspaceId ? query.data : undefined;
  const personal = workspaceId ? undefined : index.data?.personal;
  const bigBang = useFeatures().hasFeature(Feature.BIGBANG);
  const loaded = Boolean(workspace ?? personal);
  useEffect(() => {
    // eslint-disable-next-line unicorn/prefer-query-selector -- The anchor is a plain id, not a selector.
    if (anchor && loaded) document.getElementById(anchor)?.scrollIntoView();
  }, [anchor, loaded]);
  const readOnly = !canCollaborate || (workspaceId && workspace?.member.role !== "Admin");
  const run: Run = async (command) => {
    setBusy(true);
    setError("");
    try {
      const result = await callTool<{ invitationEmailSent?: boolean }>(app, "manage_team_workspace", {
        workspaceId,
        command,
      });
      if (
        command.action === "deleteWorkspace" ||
        (command.action === "remove" && command.userId === workspace?.member.userId)
      ) {
        await index.refetch();
        await onLeave();
        return true;
      }
      await query.refetch();
      if (command.action === "settings" || command.action === "remove" || command.action === "member")
        await index.refetch();
      if (command.action === "invite" || command.action === "resendInvite") {
        if (result.invitationEmailSent) toast.success(copy("Invitation email sent"));
        else toast.error(copy("Invitation saved. The email could not be sent. Try again from Members."));
      }
      return true;
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : copy("Could not save changes"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <WorkspaceSettingsView
      name={workspace?.name ?? personal?.name}
      color={workspace?.color ?? personal?.color}
      back={
        <Button variant="outline" size="sm" onClick={onBack}>
          {copy("Back to posts")}
        </Button>
      }
      sections={[
        { id: "general", label: copy("General") },
        ...(workspace ? [{ id: "members", label: copy("Members") }] : []),
        ...(workspace?.files.length ? [{ id: "files", label: copy("Files") }] : []),
        ...(bigBang && loaded
          ? [
              { id: "posting-slots", label: copy("Posting slots") },
              { id: "categories", label: copy("Categories") },
            ]
          : []),
      ]}>
      {workspace ? (
        <fieldset disabled={Boolean(busy || readOnly)}>
          <TeamSettings workspace={workspace} run={run} busy={Boolean(busy || readOnly)} actionError={error} />
        </fieldset>
      ) : personal ? (
        <PersonalWorkspaceSettings
          personal={personal}
          readOnly={Boolean(readOnly)}
          save={async (values) => {
            await callTool(app, "manage_workspaces", { command: { action: "personalSettings", ...values } });
            await index.refetch();
          }}
        />
      ) : (
        <p role="status">
          {(workspaceId ? query : index).isError ? copy("Workspace unavailable.") : copy("Loading workspace…")}
        </p>
      )}
      {/* Outside the fieldset: members can still open and read these, only admins can edit. */}
      {bigBang && loaded && (
        <div className="mt-5 space-y-5">
          <SchedulingSettings workspaceId={workspaceId ?? null} canEdit={!readOnly} advanced />
        </div>
      )}
    </WorkspaceSettingsView>
  );
}
