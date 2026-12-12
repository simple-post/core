import { useState } from "react";

import { ChevronDown, Users } from "lucide-react";

import { localDateTime, scheduledInstant } from "@/lib/posting/local-date-time";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { getPlatformName, normalizePlatformId } from "../../components/visual/platforms";
import { useUiTranslation } from "../../lib/i18n/client";
import { useUiCopy } from "../../lib/i18n/use-ui-copy";
import { WEB_UPLOAD_MAX_FILES } from "../../lib/media-limits";
import { workspaceColorHex } from "../../lib/workspaces/colors";

import { Calendar, PlatformBadge } from "./calendar";
import { callTool } from "./host";

import type { Workspace } from "../../components/workspaces/types";
import type { listAccounts } from "../../lib/mcp/tools/accounts";
import type { Variant, WorkspaceCommand } from "../../lib/workspaces/contracts";
import type { ScheduleData } from "../schedule";
import type { App } from "@modelcontextprotocol/ext-apps";

type ConnectionData = Pick<Awaited<ReturnType<typeof listAccounts>>, "accounts"> & {
  connectUrl?: string;
  connectAccountsUrl?: string;
};
type TeamWorkspace = Omit<Workspace, "files"> & { files: Array<Workspace["files"][number] & { url?: string }> };
type SelectedPost = { postId: string; workspace: TeamWorkspace };

export function ScheduleWorkspacePicker({
  data,
  busy,
  onChange,
}: {
  data: ScheduleData;
  busy: boolean;
  onChange: (id?: string) => void;
}) {
  const { copy } = useUiCopy();
  if (!data.workspaceChoices || data.workspaceChoices.length < 2) return null;
  const color = workspaceColorHex(data.workspace?.color);
  return (
    <label
      className="sp-schedule-workspace"
      style={color ? { backgroundColor: `color-mix(in srgb, ${color} 20%, var(--sp-card))` } : undefined}>
      <span className="sp-sr-only">{copy("Workspace")}</span>
      <select
        value={data.workspace?.id ?? ""}
        disabled={busy}
        onChange={(event) => onChange(event.target.value || undefined)}>
        {data.workspaceChoices.map((workspace) => (
          <option key={workspace.id ?? ""} value={workspace.id ?? ""}>
            {workspace.name}
          </option>
        ))}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </label>
  );
}

export function TeamCalendar({
  app,
  data,
  workspaceId,
  busy,
  onNavigate,
  onRefresh,
}: {
  app: App;
  data: ScheduleData;
  workspaceId: string;
  busy: boolean;
  onNavigate: (input: Record<string, unknown>) => void;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useUiTranslation();
  const { copy } = useUiCopy();
  const [draftWorkspace, setDraftWorkspace] = useState<TeamWorkspace | null>(null);
  const [selected, setSelected] = useState<SelectedPost | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const permissions = data.workspacePermissions;

  async function act(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setWorking(false);
    }
  }

  async function openPost(postId: string) {
    const workspace = await callTool<TeamWorkspace>(app, "get_team_workspace", { workspaceId, postId });
    setSelected({ postId, workspace });
  }

  async function update(command: WorkspaceCommand) {
    if (!selected) return;
    await callTool(app, "update_workspace_post", { workspaceId, command });
    if (command.action === "release") setNotice(t("editorScheduled"));
    await Promise.all([openPost(selected.postId), onRefresh()]);
  }

  const post = selected?.workspace.posts[0];
  const state = selected?.workspace.states.find((value) => value.id === post?.stateId);
  const review = post?.reviews.find((item) => item.id === post.currentReviewId);
  const upcoming = post && Date.parse(post.plannedAt) > Date.now();
  const disabled = working || busy;

  return (
    <div className="sp-team-calendar" aria-busy={disabled}>
      {error ? (
        <p role="alert" className="sp-notice">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="sp-notice">
          {notice}
        </p>
      ) : null}
      <ScheduleAccounts app={app} workspaceId={workspaceId} busy={disabled} />
      <div className="sp-team-calendar-tools">
        {permissions?.canEdit ? (
          <Button
            size="sm"
            disabled={disabled}
            onClick={() =>
              void act(async () => {
                setDraftWorkspace(await callTool<TeamWorkspace>(app, "get_team_workspace", { workspaceId, limit: 1 }));
                setSelected(null);
              })
            }>
            {t("newDraft")}
          </Button>
        ) : null}
      </div>
      {draftWorkspace ? (
        <TeamDraftForm
          workspace={draftWorkspace}
          data={data}
          busy={disabled}
          onClose={() => setDraftWorkspace(null)}
          onSave={(command) =>
            void act(async () => {
              const receipt = await callTool<{ postId: string }>(app, "update_workspace_post", {
                workspaceId,
                command,
              });
              setDraftWorkspace(null);
              setNotice(t("editorDraftSaved"));
              await Promise.all([openPost(receipt.postId), onRefresh()]);
            })
          }
        />
      ) : null}
      <Calendar
        data={data}
        busy={disabled}
        selectedId={selected ? `post:${selected.postId}` : undefined}
        onSelect={({ postId }) => {
          if (postId) void act(() => openPost(postId));
        }}
        onNavigate={(input) => {
          setSelected(null);
          onNavigate(input);
        }}
      />
      {post && selected ? (
        <section className="sp-team-surface sp-team-post" aria-label={post.title}>
          <header>
            <div>
              <h3>
                <bdi>{post.title}</bdi>
              </h3>
              <small>
                {state?.name} ·{" "}
                {new Intl.DateTimeFormat(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: data.timeZone,
                }).format(new Date(post.plannedAt))}{" "}
                · {data.timeZone}
              </small>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
              {t("close")}
            </Button>
          </header>
          {(review?.snapshot.variants ?? post.variants).map((variant) => {
            const account = selected.workspace.accounts.find(({ id }) => id === variant.accountId);
            const audience =
              tiktokAudience.find(([value]) => value === variant.options?.privacyLevel)?.[1] ??
              linkedInAudience.find(([value]) => value === variant.options?.visibility)?.[1];
            return (
              <div className="sp-team-variant" key={variant.accountId ?? variant.platform}>
                <PlatformBadge platform={variant.platform} />
                <div className="min-w-0">
                  <strong>
                    <bdi>{account?.displayName ?? account?.username ?? getPlatformName(variant.platform)}</bdi>
                  </strong>
                  {audience ? (
                    <small>
                      {t("audience")} · {t(audience)}
                    </small>
                  ) : null}
                  {variant.caption ? <p>{variant.caption}</p> : null}
                  {variant.fileIds.map((id) => {
                    const file = selected.workspace.files.find((value) => value.id === id);
                    return file?.url ? (
                      <Button key={id} variant="link" size="sm" onClick={() => void app.openLink({ url: file.url! })}>
                        {file.filename}
                      </Button>
                    ) : null;
                  })}
                </div>
              </div>
            );
          })}
          {!post.deliveredAt && upcoming ? (
            <div className="sp-team-calendar-tools">
              {permissions?.canEdit &&
              (state?.kind === "draft" || state?.kind === "progress" || state?.kind === "custom") ? (
                <Button
                  disabled={disabled}
                  onClick={() =>
                    void act(() => update({ action: "submit", postId: post.id, revision: post.revision }))
                  }>
                  {copy("Submit for review")}
                </Button>
              ) : null}
              {permissions?.canApprove && state?.kind === "review" && review && !review.outcome ? (
                <Button
                  disabled={disabled}
                  onClick={() =>
                    void act(() =>
                      update({ action: "decide", postId: post.id, reviewId: review.id, outcome: "approved", body: "" }),
                    )
                  }>
                  {copy("Approve")}
                </Button>
              ) : null}
              {permissions?.canSchedule && state?.kind === "approved" && review?.outcome === "approved" ? (
                <Button
                  disabled={disabled}
                  onClick={() => void act(() => update({ action: "release", postId: post.id, reviewId: review.id }))}>
                  {t("scheduleAction")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

type DraftCommand = Extract<WorkspaceCommand, { action: "createPost" }>;
const tiktokAudience = [
  ["PUBLIC_TO_EVERYONE", "audiencePublic"],
  ["SELF_ONLY", "audienceOnlyMe"],
  ["MUTUAL_FOLLOW_FRIENDS", "audienceFriends"],
  ["FOLLOWER_OF_CREATOR", "audienceFollowers"],
] as const;
const linkedInAudience = [
  ["PUBLIC", "audiencePublic"],
  ["CONNECTIONS", "audienceConnections"],
] as const;

function TeamDraftForm({
  workspace,
  data,
  busy,
  onSave,
  onClose,
}: {
  workspace: Workspace;
  data: ScheduleData;
  busy: boolean;
  onSave: (command: DraftCommand) => void;
  onClose: () => void;
}) {
  const { t } = useUiTranslation();
  const { copy } = useUiCopy();
  const [error, setError] = useState("");
  const [destinations, setDestinations] = useState<string[]>([]);
  return (
    <form
      className="sp-team-surface sp-team-draft"
      onSubmit={(event) => {
        event.preventDefault();
        setError("");
        const form = new FormData(event.currentTarget);
        try {
          const fileIds = form.getAll("file").map(String);
          const caption = String(form.get("message")).trim();
          const variants: Variant[] = workspace.accounts
            .filter(({ id }) => destinations.includes(id))
            .map((account) => {
              const platform = normalizePlatformId(account.platform) as Variant["platform"];
              const privacyLevel = tiktokAudience.find(([value]) => value === form.get(`audience:${account.id}`))?.[0];
              const visibility = linkedInAudience.find(([value]) => value === form.get(`audience:${account.id}`))?.[0];
              const title = String(form.get(`title:${account.id}`) || "").trim();
              const boardId = String(form.get(`board:${account.id}`) || "").trim();
              return {
                platform,
                accountId: account.id,
                caption,
                fileIds,
                destination: {
                  label: account.displayName ?? account.username ?? account.platformAccountId,
                  platformAccountId: account.platformAccountId,
                },
                options: {
                  ...(privacyLevel ? { privacyLevel } : {}),
                  ...(visibility ? { visibility } : {}),
                  ...(title ? { title } : {}),
                  ...(platform === "wordpress" && form.has(`markdown:${account.id}`)
                    ? { bodyFormat: "markdown" as const }
                    : {}),
                  ...(boardId ? { boardId } : {}),
                },
              };
            });
          if (variants.length === 0) throw new Error(t("choosePostingAccounts"));
          if (!caption && fileIds.length === 0) throw new Error(copy("Add a message or media."));
          if (fileIds.length > WEB_UPLOAD_MAX_FILES)
            throw new Error(copy("Maximum {{count, number}} files allowed.", { count: WEB_UPLOAD_MAX_FILES }));
          onSave({
            action: "createPost",
            title: String(form.get("title")).trim(),
            plannedAt: scheduledInstant(String(form.get("plannedAt")), data.timeZone),
            ownerId: null,
            dueAt: null,
            variants,
          });
        } catch (error_) {
          setError(error_ instanceof Error ? error_.message : String(error_));
        }
      }}>
      <fieldset disabled={busy}>
        <legend>{t("newDraft")}</legend>
        <div className="sp-team-draft-fields">
          <label>
            {t("title")}
            <Input name="title" maxLength={80} required />
          </label>
          <label>
            {t("scheduleAction")} · {data.timeZone}
            <Input
              name="plannedAt"
              type="datetime-local"
              required
              defaultValue={
                data.anchorDate > data.todayAnchorDate
                  ? `${data.anchorDate}T09:00`
                  : localDateTime(new Date(Date.now() + 60 * 60 * 1000), data.timeZone)
              }
            />
          </label>
        </div>
        <label>
          {t("message")}
          <textarea name="message" rows={3} />
        </label>
        {workspace.accounts.length > 0 ? (
          <div className="sp-team-draft-fields">
            {workspace.accounts.map((account) => {
              const platform = normalizePlatformId(account.platform);
              const chosen = destinations.includes(account.id);
              const audience =
                platform === "tiktok" ? tiktokAudience : platform === "linkedin" ? linkedInAudience : null;
              return (
                <div key={account.id}>
                  <label className="sp-team-draft-file">
                    <input
                      type="checkbox"
                      checked={chosen}
                      onChange={(event) => {
                        setDestinations((current) =>
                          event.target.checked ? [...current, account.id] : current.filter((id) => id !== account.id),
                        );
                      }}
                    />
                    {getPlatformName(platform)} · {account.displayName ?? account.username ?? account.platformAccountId}
                  </label>
                  {chosen && audience ? (
                    <label>
                      {t("audience")}
                      <select
                        name={`audience:${account.id}`}
                        required
                        defaultValue={platform === "linkedin" ? "PUBLIC" : ""}>
                        <option value="" disabled>
                          {t("audience")}
                        </option>
                        {audience.map(([value, label]) => (
                          <option key={value} value={value}>
                            {t(label)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {chosen &&
                  (platform === "youtube" ||
                    platform === "discourse" ||
                    platform === "lemmy" ||
                    platform === "forem" ||
                    platform === "wordpress" ||
                    platform === "pinterest") ? (
                    <label>
                      {t("title")}
                      <Input name={`title:${account.id}`} required={platform === "youtube" || platform === "forem"} />
                    </label>
                  ) : null}
                  {chosen && platform === "wordpress" ? (
                    <label title={t("wordpressMarkdownHelp")}>
                      <input name={`markdown:${account.id}`} type="checkbox" /> {t("wordpressMarkdown")}
                    </label>
                  ) : null}
                  {chosen && platform === "pinterest" ? (
                    <label>
                      {copy("Board ID")}
                      <Input name={`board:${account.id}`} required />
                    </label>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p>{t("noAccounts")}</p>
        )}
        {workspace.files.length > 0 ? (
          <details>
            <summary>{t("media")}</summary>
            {workspace.files.map((file) => (
              <label key={file.id} className="sp-team-draft-file">
                <input type="checkbox" name="file" value={file.id} /> {file.filename}
              </label>
            ))}
          </details>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="sp-team-calendar-tools">
          <Button type="submit" disabled={destinations.length === 0}>
            {t("saveDraft")}
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

export function ScheduleAccounts({ app, workspaceId, busy }: { app: App; workspaceId?: string; busy: boolean }) {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [connections, setConnections] = useState<ConnectionData>();
  const [error, setError] = useState("");
  const connectUrl = connections?.connectUrl ?? connections?.connectAccountsUrl;

  async function toggle() {
    setOpen(!open);
    if (open) return;
    setLoading(true);
    setError("");
    try {
      setConnections(
        workspaceId
          ? await callTool<ConnectionData>(app, "get_workspace_connections", { workspaceId })
          : await callTool<ConnectionData>(app, "list_accounts"),
      );
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="sp-team-calendar-tools">
      <Button variant="outline" size="sm" aria-expanded={open} disabled={busy || loading} onClick={() => void toggle()}>
        <Users size={15} aria-hidden="true" /> {t("connectedAccounts")}
      </Button>
      {open ? (
        <section aria-label={t("connectedAccounts")} className="sp-team-surface w-full" aria-busy={loading}>
          {error ? <p role="alert">{error}</p> : null}
          {!error && connections ? (
            <>
              {connections.accounts.length > 0 ? (
                <ul className="sp-team-account-list">
                  {connections.accounts.map((account) => (
                    <li key={account.accountId}>
                      <PlatformBadge platform={account.platform} />
                      <span>
                        <strong>
                          <bdi>{account.displayName ?? account.username ?? getPlatformName(account.platform)}</bdi>
                        </strong>
                        <small>
                          {getPlatformName(account.platform)}
                          {account.username && account.displayName ? ` · ${account.username}` : ""}
                        </small>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t("noAccounts")}</p>
              )}
              {connectUrl ? (
                <Button variant="outline" size="sm" onClick={() => void app.openLink({ url: connectUrl })}>
                  {t("connectAccount")}
                </Button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
