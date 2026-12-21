import { lazy, Suspense, useContext, useState, type ReactNode } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Film, Images, Sparkles, Settings2 } from "lucide-react";

import { AccountSelector } from "@/components/account-selector";
import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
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
import { fitCut, videoLabel } from "@/lib/media-series/video";

import { PhotoPicker, sameLibrary } from "./photo-picker";
import { Amount, Cadence, defaults } from "./series";
import { api, field, soft, Time, Strip, shortDate } from "./series-parts";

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
      clockIssue = "A posting time falls during a clock change. Choose another time in Settings.";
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
          ? "Use at most 12 sections."
          : rows.some((r) => r.assetIds.length === 0 || r.assetIds.length > 10)
            ? "Each section needs 1–10 photos."
            : accountIds.length === 0 || destinations.includes(undefined)
              ? "Choose connected accounts."
              : youtube && rows.some((r) => r.format !== "video")
                ? "YouTube needs a video for every post."
                : ""
        : "Only ready JPEG, PNG and WebP photos can be used."
      : "Loading sections…");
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
      fail((error_ as Error).message);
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
    if (!rowsSchema.safeParse(rows).success) throw new Error("Check each post and video length.");
    try {
      validateSlots(rows, plan(), Date.now());
    } catch {
      throw new Error("Choose future publication times in order.");
    }
  }
  async function start() {
    if (review?.version !== album.version)
      throw new Error("The album changed. Close this review and check the new sections.");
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
    return (
      <fieldset disabled={busy} className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
        <div className="w-[13.5rem] max-w-full">
          <Time zone={zone} at={row.at} change={(at) => update(i, { at })} />
        </div>
        <textarea
          aria-label={"Caption for post " + (i + 1)}
          rows={1}
          placeholder="Write a caption…"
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
            Change photos
          </Button>
        )}
        {row.format === "photos" && setup.data?.fitting && (
          <select
            aria-label="Photo crop"
            className={field + " w-auto!"}
            value={row.crop}
            onChange={(e) => update(i, { crop: e.target.value as Batch["crop"] })}>
            <option value="original">Auto fit</option>
            <option value="square">Square</option>
            <option value="portrait">Portrait</option>
          </select>
        )}
        {setup.data?.video && (
          <Button
            size="sm"
            variant="outline"
            disabled={row.assetIds.length < 2 || row.assetIds.length > 10 || !data?.items.length}
            onClick={() => open(i)}>
            <Film />
            {row.format === "video" ? "Edit " + videoLabel(row).toLowerCase() : "Create video"}
          </Button>
        )}
        {row.format === "video" && (
          <>
            <Button size="sm" variant="ghost" onClick={() => update(i, { format: "photos", cut: undefined })}>
              Use photos
            </Button>
            {youtube && (
              <select
                aria-label="YouTube visibility"
                className={field + " w-auto!"}
                value={row.privacy}
                onChange={(e) => update(i, { privacy: e.target.value as Batch["privacy"] })}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            )}
          </>
        )}
      </fieldset>
    );
  }
  const message = error || query.error?.message || setup.error?.message;
  const groups = batchPhotos(ids, size);
  const previous = setup.data?.series.find((s) => s.albumId === album.id);
  const submitLabel =
    action === "draft" ? "Create drafts" : action === "review" ? "Send for approval" : "Schedule posts";
  return (
    <>
      <fieldset disabled={busy || !data} className="mb-4 grid min-w-0 gap-3 border-b pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto flex items-center gap-2 font-medium">
            <CalendarDays className="size-4 text-primary" /> {album.sections.length} posts{" "}
            <span className={soft}>· {zone}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              retime(settings);
              resize(source?.size ?? 3);
              rebuild(true);
            }}>
            <Settings2 /> Dates & grouping
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!dirty && revision > 0}
            onClick={() => run(() => save().then(() => {}))}>
            {busy ? "Working…" : dirty || !revision ? "Save changes" : "Saved"}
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
            Review posts
          </Button>
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
            <span className="text-xs font-medium">Post to</span>
            <span className={soft}>Photos fit the selected platforms automatically.</span>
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
            aria-label="Series brief"
            title="Guides photo suggestions and captions"
            placeholder="Describe the photos and story for this series"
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
              {captioned ? "Redraft captions" : "Draft captions"}
            </Button>
          )}
        </div>
        {previous && (
          <button className="cursor-pointer text-left text-xs text-primary" onClick={() => history(previous.id)}>
            Previous run · {previous.status} · Editing here leaves existing posts unchanged ↗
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
        <Suspense fallback="Loading video editor…">
          <Video
            index={video}
            items={data.items}
            rows={rows.map((r) => (r.assetIds.length >= 2 && r.assetIds.length <= 10 ? { ...r, format: "video" } : r))}
            close={() => open(undefined)}
            save={async (updated, all) => {
              if (updated[video].assetIds.length !== rows[video].assetIds.length)
                throw new Error("Remove photos in the album before editing the video.");
              await save(snapshot(updated.map((r, i) => (all || i === video ? r : rows[i]))));
              open(undefined);
            }}
          />
        </Suspense>
      )}
      {swap !== undefined && data && rows[swap] && (
        <PhotoPicker
          title={"Photos for post " + (swap + 1)}
          note="Tap a photo to swap it. Your caption, date and video settings stay in place."
          current={rows[swap].assetIds.flatMap((id) => data.items.find((a) => a.id === id) ?? [])}
          taken={
            new Map(sections.flatMap((s, i) => (i === swap ? [] : s.ids.map((id) => [id, "post " + (i + 1)] as const))))
          }
          albumId={origin}
          albums={choices}
          brief={settings.brief.trim() || source?.query}
          min={rows[swap].format === "video" ? 2 : 1}
          confirm="Replace photos"
          close={() => pick(undefined)}
          save={async (picked) => {
            if (target?.version !== album.version)
              throw new Error("The album changed. Reopen this post before editing.");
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
          <DialogTitle>Adjust the series</DialogTitle>
          <DialogDescription>
            Reset dates in section order or rebuild sections from the current photos. Rebuilding replaces section names,
            captions and video edits.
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
            Reset dates only
          </Button>
          <Amount label="Photos per post" value={size} max={10} change={resize} />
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
            Rebuild {groups.length} sections
          </Button>
          {message && <p role="alert">{message}</p>}
        </DialogContent>
      </Dialog>
      <Dialog open={!!review} onOpenChange={(v) => !busy && !v && show(undefined)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          <DialogTitle>Review {rows.length} posts</DialogTitle>
          <DialogDescription>
            {destinations.map((a) => a?.label + " · " + a?.platform).join(", ")} · {zone}
          </DialogDescription>
          {previous && (
            <p className="text-sm text-amber-500">This creates another batch. Previous posts will stay in place.</p>
          )}
          {rows.map((row, i) => (
            <div key={i} className="grid min-w-0 gap-2 border-t pt-3">
              <strong className="text-sm">
                {shortDate(row.at, zone)} ·{" "}
                {row.format === "video"
                  ? videoLabel(row) + (youtube ? " · " + row.privacy : "")
                  : row.crop === "original"
                    ? "Auto fit"
                    : row.crop}
              </strong>
              <Strip row={row} items={data?.items ?? []} />
              <p className="text-sm whitespace-pre-wrap break-words">{row.caption}</p>
              {row.format === "video" && <PreviewVideo row={row} workspaceId={workspaceId} busy={busy} />}
            </div>
          ))}
          <div className="sticky -bottom-6 flex flex-wrap items-center gap-2 border-t bg-card py-4">
            <select
              aria-label="Posting mode"
              className={field + " w-auto!"}
              disabled={busy}
              value={action}
              onChange={(e) => change({ action: e.target.value as Settings["action"] })}>
              <option value="draft">Drafts</option>
              {workspaceId ? <option value="review">Team approval</option> : <option value="schedule">Schedule</option>}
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
        Video failed. Change motion or photo order to retry.
      </span>
    );
  if (!requested && !render.data?.url && stage && ["importing", "queued", "rendering"].includes(stage))
    return (
      <div role="status" className={soft}>
        {stage === "rendering"
          ? "Rendering video…"
          : stage === "queued"
            ? "Waiting for renderer…"
            : "Preparing photos…"}
        <progress className="block h-1 w-full accent-primary" />
      </div>
    );
  if (render.data?.url) return <video controls className="max-h-64 max-w-full" src={render.data.url} />;
  return (
    <>
      {render.error && (
        <p role="alert" className="text-sm text-destructive">
          {render.error.message}
        </p>
      )}
      {requested && !render.isError && (
        <div role="status" className="min-w-40 space-y-1 text-xs text-muted-foreground">
          {render.data?.stage === "rendering"
            ? "Rendering video…"
            : render.data?.stage === "queued"
              ? "Waiting for renderer…"
              : "Preparing photos…"}
          <progress
            aria-label="Video preview progress"
            className="block h-1.5 w-full accent-primary"
            max={3}
            value={render.data?.stage === "rendering" ? 2 : render.data?.stage === "queued" ? 1 : undefined}
          />
        </div>
      )}
      {(!requested || render.isError) && (
        <Button
          disabled={busy || render.isFetching}
          variant="outline"
          onClick={() => (requested ? void render.refetch() : request(true))}>
          <Film />
          {stage === "ready" ? "Play video" : render.isError ? "Retry preview" : "Preview video"}
        </Button>
      )}
    </>
  );
}
