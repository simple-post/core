import { lazy, Suspense, useContext, useState, type ReactNode } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Film, Images, Sparkles, Settings2 } from "lucide-react";

import { AccountSelector } from "@/components/account-selector";
import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import {
  batchPhotos,
  nextSlot,
  rowsSchema,
  validateSlots,
  type Settings,
  type Batch,
  type Config,
  type Setup,
} from "@/lib/media-series/plan";
import { fitCut } from "@/lib/media-series/video";

import { PhotoPicker, sameLibrary } from "./photo-picker";
import { Amount, Cadence, defaults } from "./series";
import { api, field, soft, Time, Strip, shortDate, localVideoLabel, statusName } from "./series-parts";
import { VideoProgress } from "./video-progress";

import type { Album, Item } from "./client";

const Video = lazy(() => import("./series-video"));
type Lineup = {
  draft: { revision: number; settings: Settings } | null;
  sections: { id: string; ids: string[] }[];
  items: Item[];
  complete: boolean;
};
type Props = {
  album?: Album;
  /** Albums to choose replacement photos from when the series has no source album. */
  albums?: Album[];
  ai: boolean;
  refresh: () => Promise<void>;
  history: (id: string) => void;
  children: (controls?: (id: string) => ReactNode) => ReactNode;
};
export function Studio({ album, ...props }: Props) {
  if (!album?.series) return props.children();
  return <Editor key={album.id} album={album} {...props} />;
}
function Editor({ album, albums, children, ai, refresh, history }: Props & { album: Album }) {
  const { copy, locale } = useUiCopy();
  const context = useContext(MediaContext);
  const workspaceId = context?.workspaceId ?? null;
  const key = ["media-library", context?.userId, "studio", album.id];
  const scope = { workspaceId, albumId: album.id, version: album.version };
  const setup = useQuery({ queryKey: [...key, "setup"], queryFn: () => api<Setup>("setup", { workspaceId }) });
  const query = useQuery({
    queryKey: [...key, album.version],
    queryFn: () => api<Lineup>("lineup", scope),
    retry: false,
  });
  const [base] = useState(defaults);
  // Keep unsaved settings while filtering, switching albums, or reopening the assistant.
  const client = useQueryClient();
  const scratch = ["series-unsaved", context?.userId, album.id];
  type Draft = { revision: number; settings: Settings };
  const [draft, edit] = useState<Draft | undefined>(() => client.getQueryData<Draft>(scratch));
  const [dirty, mark] = useState(!!draft);
  function stage(value: Draft) {
    client.setQueryData(scratch, value);
    mark(true);
    edit(value);
  }
  const [busy, work] = useState(false);
  const [error, fail] = useState("");
  const [video, open] = useState<number>();
  const [target, pick] = useState<{ index: number; version: number }>();
  const swap = target?.index;
  const [review, show] = useState<{ key: string; version: number }>();
  const [regroup, rebuild] = useState(false);
  const [size, resize] = useState(3);
  const [schedule, retime] = useState(base);
  const data = query.data;
  const { revision, settings } = draft ?? data?.draft ?? { revision: 0, settings: base };
  const accounts = setup.data?.spaces[0]?.accounts ?? [];
  const { accountIds, zone, source, action } = settings;
  const destinations = accountIds.map((id) => accounts.find((a) => a.id === id));
  const youtube = destinations.some((a) => a?.platform.toLowerCase() === "youtube");
  const sections = data?.sections ?? [];
  // Replacements come from the source album. A series built from selected
  // photos has none, so the user chooses among albums of the same library.
  const choices = (albums ?? []).filter(
    (a) => !a.series && sameLibrary(a.id, album.id) && a.sections.some((s) => s._count.sectionAssets),
  );
  const origin = source && (!albums || choices.some((a) => a.id === source.albumId)) ? source.albumId : undefined;
  let clockIssue = "";
  function slot(i: number) {
    try {
      return nextSlot(settings.first, i * settings.days, zone);
    } catch {
      clockIssue = copy("A posting time falls during a clock change. Choose another time in Settings.");
      return settings.first;
    }
  }
  const ids = sections.flatMap((s) => s.ids);
  const rows: Batch[] = sections.map((s, i) => {
    const saved = settings.posts.find((p) => p.sectionId === s.id);
    const assetIds =
      saved?.order?.length === s.ids.length && saved.order.every((id) => s.ids.includes(id)) ? saved.order : s.ids;
    const video = saved?.format === "video" && assetIds.length >= 2;
    return {
      accountId: accountIds[0] ?? "",
      assetIds,
      caption: saved?.caption ?? "",
      crop: saved?.crop ?? "original",
      motion: saved?.motion ?? "zoom_in",
      privacy: saved?.privacy ?? "private",
      at: saved?.at ?? slot(i),
      format: video ? "video" : "photos",
      cut: video && saved.cut ? fitCut(saved.cut, assetIds.length) : undefined,
    };
  });
  const issue =
    clockIssue ||
    (data
      ? data.complete
        ? rows.length > 12
          ? copy("Use at most 12 sections.")
          : rows.some((r) => r.assetIds.length === 0 || r.assetIds.length > 10)
            ? copy("Each section needs 1–10 photos.")
            : accountIds.length === 0 || destinations.includes(undefined)
              ? copy("Choose connected accounts.")
              : youtube && rows.some((r) => r.format !== "video")
                ? copy("YouTube needs a video for every post.")
                : ""
        : copy("Only ready JPEG, PNG and WebP photos can be used.")
      : copy("Loading sections…"));
  const captioned = rows.length > 0 && rows.every((r) => r.caption.trim());
  function snapshot(next = rows): Settings {
    return {
      ...settings,
      repeat: false,
      posts: next.map(({ accountId: _, assetIds, ...post }, i) => ({
        ...post,
        sectionId: sections[i].id,
        order: post.format === "video" ? assetIds : undefined,
      })),
    };
  }
  function change(patch: Partial<Settings>, next = rows) {
    fail("");
    stage({ revision, settings: { ...snapshot(next), ...patch } });
  }
  function update(i: number, patch: Partial<Batch>) {
    change(
      {},
      rows.map((r, j) => (i === j ? { ...r, ...patch } : r)),
    );
  }
  async function run(fn: () => Promise<void>) {
    work(true);
    fail("");
    try {
      await fn();
    } catch (error_) {
      fail(copy((error_ as Error).message));
    } finally {
      work(false);
    }
  }
  async function save(next = snapshot()) {
    const result = await api<{ revision: number }>("save", { ...scope, revision, settings: next });
    const saved = { revision: result.revision, settings: next };
    client.setQueryData<Lineup>([...key, album.version], (old) => (old ? { ...old, draft: saved } : old));
    edit(saved);
    client.removeQueries({ queryKey: scratch, exact: true });
    mark(false);
    return result.revision;
  }
  async function captions() {
    const { captions } = await api<{ captions: string[] }>("captions", { workspaceId, brief: settings.brief, rows });
    // Fill the gaps first. Only an explicit redraft replaces captions that exist.
    change(
      { generate: true },
      rows.map((r, i) => ({ ...r, caption: captioned || !r.caption.trim() ? captions[i] : r.caption })),
    );
  }
  function plan(): Config {
    return { workspaceId, accountIds, brief: settings.brief, action, repeat: null, albumId: album.id };
  }
  function check() {
    if (issue) throw new Error(issue);
    if (!rowsSchema.safeParse(rows).success) throw new Error(copy("Check each post and video length."));
    try {
      validateSlots(rows, plan(), Date.now());
    } catch {
      throw new Error(copy("Choose future publication times in order."));
    }
  }
  async function start() {
    if (review?.version !== album.version)
      throw new Error(copy("The album changed. Close this review and check the new sections."));
    check();
    const result = await api<{ id: string }>("start", {
      workspaceId,
      plan: {
        config: plan(),
        name: album.name.slice(0, 80),
        rows,
        albumVersion: album.version,
        revision,
        requestKey: review?.key,
      },
    });
    show(undefined);
    client.removeQueries({ queryKey: scratch, exact: true });
    mark(false);
    edit(undefined);
    await refresh();
    history(result.id);
  }
  function controls(id: string) {
    const i = sections.findIndex((s) => s.id === id);
    const row = rows[i];
    if (!row) return null;
    const videoBlocked =
      row.assetIds.length < 2 || row.assetIds.length > 10
        ? copy("Choose 2 to {{count, number}} photos to create a video.", { count: 10 })
        : data?.items.length
          ? ""
          : copy("Photos are still loading or unavailable.");
    return (
      <fieldset disabled={busy} className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
        <div className="w-[13.5rem] max-w-full">
          <Time zone={zone} at={row.at} change={(at) => update(i, { at })} />
        </div>
        <textarea
          aria-label={copy("Caption for post {{number, number}}", { number: i + 1 })}
          rows={1}
          placeholder={copy("Write a caption…")}
          className={
            field + " h-auto! min-h-9 max-h-32 min-w-36 flex-1 max-sm:basis-full field-sizing-content resize-y py-2"
          }
          maxLength={5000}
          value={row.caption}
          onChange={(e) => update(i, { caption: e.target.value })}
        />
        {(origin || choices.length > 0) && (
          <Button
            size="sm"
            variant="outline"
            disabled={!data?.items.length}
            onClick={() => pick({ index: i, version: album.version })}>
            <Images />
            {copy("Change photos")}
          </Button>
        )}
        {row.format === "photos" && setup.data?.fitting && (
          <select
            aria-label={copy("Photo crop")}
            className={field + " w-auto!"}
            value={row.crop}
            onChange={(e) => update(i, { crop: e.target.value as Batch["crop"] })}>
            <option value="original">{copy("Auto fit")}</option>
            <option value="square">{copy("Square")}</option>
            <option value="portrait">{copy("Portrait")}</option>
          </select>
        )}
        {setup.data?.video && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={!!videoBlocked}
              aria-describedby={videoBlocked ? "video-reason-" + id : undefined}
              onClick={() => open(i)}>
              <Film />
              {row.format === "video" ? localVideoLabel(row, copy, true) : copy("Create video")}
            </Button>
            {videoBlocked && (
              <span id={"video-reason-" + id} className={soft}>
                {videoBlocked}
              </span>
            )}
          </>
        )}
        {row.format === "video" && (
          <>
            <Button size="sm" variant="ghost" onClick={() => update(i, { format: "photos", cut: undefined })}>
              {copy("Use photos")}
            </Button>
            {youtube && (
              <select
                aria-label={copy("YouTube visibility")}
                className={field + " w-auto!"}
                value={row.privacy}
                onChange={(e) => update(i, { privacy: e.target.value as Batch["privacy"] })}>
                <option value="private">{copy("Private")}</option>
                <option value="unlisted">{copy("Unlisted")}</option>
                <option value="public">{copy("Public")}</option>
              </select>
            )}
          </>
        )}
      </fieldset>
    );
  }
  const message = error || copy(query.error?.message ?? setup.error?.message ?? "");
  const groups = batchPhotos(ids, size);
  const previous = setup.data?.series.find((s) => s.albumId === album.id);
  const submitLabel =
    action === "draft"
      ? copy("Create drafts")
      : action === "review"
        ? copy("Send for approval")
        : copy("Schedule posts");
  const privacyName = { private: copy("Private"), unlisted: copy("Unlisted"), public: copy("Public") };
  const cropName = { original: copy("Auto fit"), square: copy("Square"), portrait: copy("Portrait") };
  return (
    <>
      <fieldset disabled={busy || !data} className="mb-4 grid min-w-0 gap-3 border-b pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto flex items-center gap-2 font-medium">
            <CalendarDays className="size-4 text-primary" />{" "}
            {copy("{{count, number}} posts", { count: album.sections.length })} <span className={soft}>· {zone}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              retime(settings);
              resize(source?.size ?? 3);
              rebuild(true);
            }}>
            <Settings2 /> {copy("Dates & grouping")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!dirty && revision > 0}
            onClick={() => run(() => save().then(() => {}))}>
            {busy ? copy("Working…") : dirty || !revision ? copy("Save changes") : copy("Saved")}
          </Button>
          <Button
            size="sm"
            onClick={() =>
              run(async () => {
                check();
                await save();
                show({ key: crypto.randomUUID(), version: album.version });
              })
            }>
            {copy("Review posts")}
          </Button>
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
            <span className="text-xs font-medium">{copy("Post to")}</span>
            <span className={soft}>{copy("Photos fit the selected platforms automatically.")}</span>
          </div>
          <AccountSelector
            layout="row"
            compact
            workspaceId={workspaceId}
            maxSelections={20}
            selectedAccountIds={accountIds}
            onSelectionChange={(accountIds) => change({ accountIds })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            maxLength={400}
            className={field + " min-w-40 flex-1"}
            aria-label={copy("Series brief")}
            title={copy("Guides photo suggestions and captions")}
            placeholder={copy("Describe the photos and story for this series")}
            value={settings.brief}
            onChange={(e) => change({ brief: e.target.value })}
          />
          {ai && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                run(async () => {
                  if (issue) throw new Error(issue);
                  await captions();
                })
              }>
              <Sparkles />
              {captioned ? copy("Redraft captions") : copy("Draft captions")}
            </Button>
          )}
        </div>
        {previous && (
          <button className="cursor-pointer text-left text-xs text-primary" onClick={() => history(previous.id)}>
            {copy("Previous run · {{status}} · Editing here leaves existing posts unchanged", {
              status: statusName(previous.status, copy),
            })}{" "}
            ↗
          </button>
        )}
        {clockIssue && <p role="alert">{clockIssue}</p>}
        {message && !review && !regroup && (
          <p role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
      </fieldset>
      {children(controls)}
      {video !== undefined && data && rows[video] && (
        <Suspense fallback={copy("Loading video editor…")}>
          <Video
            index={video}
            items={data.items}
            rows={rows.map((r) => (r.assetIds.length >= 2 && r.assetIds.length <= 10 ? { ...r, format: "video" } : r))}
            close={() => open(undefined)}
            save={async (updated, all) => {
              if (updated[video].assetIds.length !== rows[video].assetIds.length)
                throw new Error(copy("Remove photos in the album before editing the video."));
              await save(snapshot(updated.map((r, i) => (all || i === video ? r : rows[i]))));
              open(undefined);
            }}
          />
        </Suspense>
      )}
      {swap !== undefined && data && rows[swap] && (
        <PhotoPicker
          title={copy("Photos for post {{number, number}}", { number: swap + 1 })}
          note={copy("Tap a photo to swap it. Your caption, date and video settings stay in place.")}
          current={rows[swap].assetIds.flatMap((id) => data.items.find((a) => a.id === id) ?? [])}
          taken={
            new Map(
              sections.flatMap((s, i) =>
                i === swap ? [] : s.ids.map((id) => [id, copy("post {{number, number}}", { number: i + 1 })] as const),
              ),
            )
          }
          albumId={origin}
          albums={choices}
          brief={settings.brief.trim() || source?.query}
          min={rows[swap].format === "video" ? 2 : 1}
          confirm={copy("Replace photos")}
          close={() => pick(undefined)}
          save={async (picked) => {
            if (target?.version !== album.version)
              throw new Error(copy("The album changed. Reopen this post before editing."));
            const assetIds = picked.map((item) => item.id);
            await api("replace", { ...scope, sectionId: sections[swap].id, assetIds });
            if (rows[swap].format === "video") update(swap, { assetIds });
            // Close before the album reloads so the picker cannot reopen on the new lineup.
            pick(undefined);
            await refresh();
          }}
        />
      )}
      <Dialog open={regroup} onOpenChange={(v) => !busy && rebuild(v)}>
        <DialogContent>
          <DialogTitle>{copy("Adjust the series")}</DialogTitle>
          <DialogDescription>
            {copy(
              "Reset dates in section order or rebuild sections from the current photos. Rebuilding replaces section names, captions and video edits.",
            )}
          </DialogDescription>
          <Cadence settings={schedule} change={(v) => retime({ ...schedule, ...v })} />
          <Button
            variant="outline"
            onClick={() =>
              run(async () => {
                change(
                  { first: schedule.first, days: schedule.days },
                  rows.map((r, i) => ({ ...r, at: nextSlot(schedule.first, i * schedule.days, zone) })),
                );
                rebuild(false);
              })
            }>
            {copy("Reset dates only")}
          </Button>
          <Amount label={copy("Photos per post")} value={size} max={10} change={resize} />
          <Button
            disabled={busy || !data?.complete || groups.length === 0 || groups.length > 12}
            onClick={() =>
              run(async () => {
                await api("regroup", { ...scope, groups });
                await refresh();
                stage({
                  revision,
                  settings: { ...schedule, source: source ? { ...source, size, order: "ordered" } : null, posts: [] },
                });

                rebuild(false);
              })
            }>
            {copy("Rebuild {{count, number}} sections", { count: groups.length })}
          </Button>
          {message && <p role="alert">{message}</p>}
        </DialogContent>
      </Dialog>
      <Dialog open={!!review} onOpenChange={(v) => !busy && !v && show(undefined)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          <DialogTitle>{copy("Review {{count, number}} posts", { count: rows.length })}</DialogTitle>
          <DialogDescription>
            {destinations.map((a) => a?.label + " · " + a?.platform).join(", ")} · {zone}
          </DialogDescription>
          {previous && (
            <p className="text-sm text-amber-500">
              {copy("This creates another batch. Previous posts will stay in place.")}
            </p>
          )}
          {rows.map((row, i) => (
            <div key={i} className="grid min-w-0 gap-2 border-t pt-3">
              <strong className="text-sm">
                {shortDate(row.at, zone, locale)} ·{" "}
                {row.format === "video"
                  ? localVideoLabel(row, copy) + (youtube ? " · " + privacyName[row.privacy] : "")
                  : cropName[row.crop]}
              </strong>
              <Strip row={row} items={data?.items ?? []} />
              <p className="text-sm whitespace-pre-wrap break-words">{row.caption}</p>
              {row.format === "video" && <PreviewVideo row={row} workspaceId={workspaceId} busy={busy} />}
            </div>
          ))}
          <div className="sticky -bottom-6 flex flex-wrap items-center gap-2 border-t bg-card py-4">
            <select
              aria-label={copy("Posting mode")}
              className={field + " w-auto!"}
              disabled={busy}
              value={action}
              onChange={(e) => change({ action: e.target.value as Settings["action"] })}>
              <option value="draft">{copy("Drafts")}</option>
              {workspaceId ? (
                <option value="review">{copy("Team approval")}</option>
              ) : (
                <option value="schedule">{copy("Schedule")}</option>
              )}
            </select>
            <Button className="ml-auto" disabled={busy} onClick={() => run(start)}>
              {submitLabel} · {rows.length}
            </Button>
            {message && (
              <p role="alert" className="w-full text-sm text-destructive">
                {message}
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function PreviewVideo({
  row,
  workspaceId,
  busy,
  stage,
}: {
  stage?: string | null;
  row: Batch;
  workspaceId: string | null;
  busy: boolean;
}) {
  const { copy } = useUiCopy();
  const [requested, request] = useState(false);
  const ctx = useContext(MediaContext);
  const userId = ctx?.userId;
  const client = useQueryClient();
  const render = useQuery({
    queryKey: ["series-render", userId, workspaceId, row.assetIds, row.cut, row.motion],
    queryFn: async () => {
      const result = await api<{ url: string | null; stage?: string }>("render", { row, workspaceId });
      // This request can finish after the editor has been closed.
      void client.invalidateQueries({ queryKey: ["media-library", userId, ctx?.workspaceId, "day-list"] });
      return result;
    },
    enabled: requested,
    retry: false,
    staleTime: 60_000,
    refetchInterval: (query) => (query.state.error || query.state.data?.url ? false : 6000),
  });
  if (!requested && stage?.includes("failed"))
    return (
      <span role="alert" className="text-sm text-destructive">
        {copy("Video failed. Change motion or photo order to retry.")}
      </span>
    );
  if (!requested && !render.data?.url && stage && ["importing", "queued", "rendering"].includes(stage))
    return <VideoProgress stage={stage} />;
  if (render.data?.url) return <video controls className="max-h-64 max-w-full" src={render.data.url} />;
  return (
    <>
      {render.error && (
        <p role="alert" className="text-sm text-destructive">
          {copy(render.error.message)}
        </p>
      )}
      {requested && !render.isError && <VideoProgress stage={render.data?.stage ?? stage} />}
      {(!requested || render.isError) && (
        <Button
          disabled={busy || render.isFetching}
          variant="outline"
          onClick={() => (requested ? void render.refetch() : request(true))}>
          <Film />
          {stage === "ready" ? copy("Play video") : render.isError ? copy("Retry preview") : copy("Preview video")}
        </Button>
      )}
    </>
  );
}
