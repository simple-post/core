import { lazy, Suspense, useEffect, useMemo, useState } from "react";

import { ArrowRight, CalendarRange, Check, Layers3, LoaderCircle, Repeat2, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  batchPhotos,
  nextSlot,
  rowsSchema,
  validateSlots,
  type Batch,
  type Config,
  type Source,
  type PlanSummary,
  type Setup,
} from "@/lib/media-series/plan";
import { videoLabel } from "@/lib/media-series/video";
import { cn } from "@/lib/utils";

import { Account, Activity, api, Field, field, Format, shortDate, soft, Strip, Time } from "./series-parts";
import { PickPhotos } from "./series-picker";

import type { Album, Item } from "./client";

const SeriesVideo = lazy(() => import("./series-video"));
type Props = { activity?: string; albums: Album[]; albumId: string; selected: Item[]; ai: boolean; close: () => void };
type Preview = { groups: string[][]; items: Item[] };
const initialTime = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return d.toISOString();
};
const numberOptions = (max: number) => Array.from({ length: max }, (_, i) => <option key={i}>{i + 1}</option>);
const tabs = ["Build", "Edit posts", "Review"];
export function Series({ albums, albumId, selected, ai, close, activity }: Props) {
  const [step, go] = useState(activity === undefined ? 0 : 3);
  const [description, describe] = useState("");
  const [filter, search] = useState("");
  const [picking, pick] = useState(false);
  const [manual, handpick] = useState<Item[]>();
  const [editor, openEditor] = useState(false);
  const [applied, notice] = useState("");

  const [setup, setSetup] = useState<Setup>();
  const [series, list] = useState<PlanSummary[]>([]);
  const [busy, work] = useState(false);
  const [error, fail] = useState("");
  const [workspaceId, workspace] = useState<string | null>(null);
  const [accountId, account] = useState("");
  const [action, choose] = useState<Config["action"]>("draft");
  const [repeat, automate] = useState(false);
  const [generate, autoCaption] = useState(false);
  const [brief, prompt] = useState("");
  const [caption, fixed] = useState("");
  const [at, time] = useState(initialTime);
  const [days, gap] = useState(1);
  const [limit, posts] = useState(3);
  const [format, mode] = useState<Batch["format"]>("photos");
  const [source, setSource] = useState<Source>({
    albumId: selected.length > 0 ? "" : albumId || albums.find((a) => !a.unsorted)?.id || albums[0]?.id || "",
    order: "ordered",
    size: Math.min(3, selected.length || 3),
  });
  const [loading, loadingPreview] = useState(false);
  const [preview, show] = useState<Preview>({ groups: [], items: [] });
  const [rows, edit] = useState<Batch[]>([]);
  const [index, focus] = useState(0);
  const [name, title] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const [confirmed, confirm] = useState(false);
  const [started, saved] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const space = setup?.spaces.find((s) => s.id === workspaceId);
  const accounts = space?.accounts ?? [];
  const album = albums.find((a) => a.id === source.albumId);
  const fromSelection = !album;
  const row = rows[index];
  const first = rows[0];
  const youtube = (id: string) => accounts.some((a) => a.id === id && a.platform === "youtube");
  const label = action === "review" ? "Send for approval" : action === "schedule" ? "Schedule posts" : "Create drafts";
  const config: Config = {
    brief: description,
    workspaceId,
    action,
    repeat:
      repeat && first
        ? {
            ...source,
            days,
            zone,
            format: first.format,
            crop: first.crop,
            motion: first.motion,
            cut: first.cut,
            privacy: first.privacy,
            accountId: first.accountId,
            caption,
            generate,
            brief,
          }
        : null,
  };
  const slots = useMemo(() => {
    try {
      return preview.groups.map((_, i) => (i ? nextSlot(at, i * days, zone) : at));
    } catch {
      return null;
    }
  }, [preview.groups, at, days, zone]);
  const dirtyFilter = !!album && filter.trim() !== (source.query ?? "");
  const valid =
    !dirtyFilter && !loading && !!slots && preview.groups.length > 0 && preview.groups.length <= 12 && !!accountId;
  const selection = selected.filter(
    (i) => i.status === "ready" && ["image/jpeg", "image/png", "image/webp"].includes(i.mimeType),
  );
  useEffect(() => {
    let live = true;
    api<Setup>("setup")
      .then((result) => {
        if (live) {
          setSetup(result);
          list(result.series);
          account(result.spaces[0]?.accounts[0]?.id || "");
        }
      })
      .catch((error_) => {
        if (live) {
          fail(error_.message);
          loadingPreview(false);
        }
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (step !== 0) return;
    if (manual) {
      fail("");
      show({
        items: manual,
        groups: batchPhotos(
          manual.map((i) => i.id),
          source.size,
        ),
      });
      loadingPreview(false);
      return;
    }
    let live = true;
    fail("");
    show({ items: [], groups: [] });
    loadingPreview(!!source.albumId);
    if (!source.albumId) {
      const photos = selected.filter(
        (i) => i.status === "ready" && ["image/jpeg", "image/png", "image/webp"].includes(i.mimeType),
      );
      show({
        items: photos,
        groups: batchPhotos(
          photos.map((i) => i.id),
          source.size,
        ),
      });
      return;
    }
    api<Preview>("preview", { source, limit })
      .then((result) => {
        if (live) {
          show(result);
          loadingPreview(false);
        }
      })
      .catch((error_) => {
        if (live) {
          fail(error_.message);
          loadingPreview(false);
        }
      });
    return () => {
      live = false;
    };
  }, [source, limit, selected, step, manual]);
  useEffect(() => {
    if (step !== 3 || !series.some((s) => s.status === "active") || busy) return;
    let live = true;
    const id = setInterval(() => {
      api<PlanSummary[]>("status")
        .then((value) => {
          if (live) list(value);
        })
        .catch(() => {
          if (live) fail("Could not refresh activity.");
        });
    }, 4000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [busy, series, step]);
  function changeSource(update: Partial<Source>) {
    handpick(undefined);
    setSource({ ...source, ...update });
  }
  function patch(update: Partial<Batch>) {
    edit(rows.map((item, i) => (index === i ? { ...item, ...update } : item)));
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
  async function advance() {
    if (step === 0) {
      if (format === "video" && preview.groups.some((g) => g.length < 2))
        throw new Error("Choose at least two photos per video, including the final batch.");
      if (youtube(accountId) && format !== "video") throw new Error("Choose video for YouTube.");
      edit(
        preview.groups.map((assetIds, i) => ({
          assetIds,
          accountId,
          format,
          caption: "",
          at: slots![i],
          crop: "original",
          motion: "zoom_in",
          privacy: "private",
        })),
      );
      if (!name) title(album?.name || "Selected photos");
      prompt(description);
      notice("");
      focus(0);
      go(1);
      return;
    }
    if (step === 1) {
      if (!name.trim() || !rowsSchema.safeParse(rows).success)
        throw new Error("Name your series and check that each video has at least two photos.");
      if (rows.some((r) => youtube(r.accountId) && r.format !== "video"))
        throw new Error("Choose video for every YouTube post.");
      validateSlots(rows, config, Date.now());
      confirm(false);
      go(2);
      return;
    }
    validateSlots(rows, config, Date.now());
    const result = await api<{ id: string }>("start", { plan: { name, rows, config, requestKey: key } });
    list([
      {
        id: result.id,
        name,
        brief: description,
        status: "active",
        count: 0,
        pending: rows.map((r) => ({ slot: r.at })),
        repeat,
        workspaceId,
        action,
        nextAt: new Date().toISOString(),
        lastSlot: null,
        error: null,
      },
      ...series.filter((s) => s.id !== result.id),
    ]);
    saved(true);
    go(3);
  }
  function write() {
    void run(async () => {
      const result = await api<{ captions: string[] }>("captions", { workspaceId, rows, brief });
      edit((current) => current.map((item, i) => ({ ...item, caption: result.captions[i] })));
    });
  }
  const future = accounts.find((a) => a.id === first?.accountId);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}>
      <DialogContent className="flex h-[min(876px,94dvh)] max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1140px)]">
        <header className="flex shrink-0 items-center gap-3 border-b px-5 py-4 pr-11 sm:px-7 sm:pr-14">
          <span className="hidden size-9 place-items-center rounded-xl bg-primary text-primary-foreground sm:grid">
            <Layers3 size={20} />
          </span>
          <DialogTitle className="text-base">{step === 3 ? "Series activity" : "Create a series"}</DialogTitle>
          <DialogDescription className="sr-only">Turn your photos into a series of social posts.</DialogDescription>
          {step !== 3 && (
            <nav className="ml-auto flex items-center gap-2 text-xs sm:gap-4">
              {tabs.map((tab, i) => (
                <span
                  key={tab}
                  className={cn(
                    "items-center gap-2 font-medium",
                    step === i ? "flex" : "hidden text-muted-foreground sm:flex",
                  )}>
                  <span
                    className={cn(
                      "grid size-5 place-items-center rounded-full text-[11px]",
                      i === step ? "bg-foreground text-background" : "bg-muted",
                    )}>
                    {i < step ? <Check size={12} /> : i + 1}
                  </span>
                  {tab}
                </span>
              ))}
            </nav>
          )}
        </header>
        <div key={step} className="min-h-0 flex-1 overflow-y-auto bg-muted/25">
          {!setup && !error && <LoaderCircle className="mx-auto mt-16 animate-spin" />}
          {setup && step === 0 && (
            <div className="grid min-h-full grid-cols-1 md:grid-cols-[320px_minmax(0,1fr)] md:grid-rows-[auto_1fr]">
              <div className="min-w-0 space-y-3 p-5 pb-0 sm:p-7 sm:pb-0 md:col-start-2">
                <Field label="Describe your series">
                  <textarea
                    maxLength={400}
                    className={field + " h-20 resize-none py-2"}
                    value={description}
                    onChange={(e) => describe(e.target.value)}
                    placeholder="A week on the coast. Start with quiet beaches, then show the cliffs at sunset."
                  />
                </Field>
                {ai && (
                  <p className={soft}>
                    The description guides AI captions. {album && "Use it to filter photos or search separately."}
                  </p>
                )}
                {album && (
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (dirtyFilter) changeSource({ query: filter.trim() || undefined });
                    }}>
                    <input
                      aria-label="Filter photos"
                      className={field + " min-w-36 flex-1"}
                      maxLength={400}
                      placeholder="Filter photos, e.g. cliffs at sunset"
                      value={filter}
                      onChange={(e) => search(e.target.value)}
                    />
                    {description.trim() && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          search(description.trim());
                          changeSource({ query: description.trim() });
                        }}>
                        Use description
                      </Button>
                    )}
                    {(source.query || filter) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          search("");
                          changeSource({ query: undefined });
                        }}>
                        Clear
                      </Button>
                    )}
                    <Button
                      size="sm"
                      type="submit"
                      variant={dirtyFilter ? "default" : "outline"}
                      disabled={!dirtyFilter}>
                      Filter photos
                    </Button>
                  </form>
                )}
              </div>
              <aside className="mt-5 min-w-0 space-y-4 border-r bg-card p-5 sm:p-6 md:col-start-1 md:row-span-2 md:row-start-1 md:mt-0">
                <Field label="Photo source">
                  <select
                    className={field}
                    value={source.albumId}
                    onChange={(e) => {
                      changeSource({ albumId: e.target.value, sectionId: undefined, order: "ordered" });
                      automate(false);
                    }}>
                    {selected.length > 0 && <option value="">Selection · {selection.length} photos</option>}
                    {albums.map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </Field>
                {album && (
                  <>
                    <Field label="Section">
                      <select
                        className={field}
                        value={source.sectionId ?? ""}
                        onChange={(e) =>
                          changeSource({
                            sectionId: e.target.value || undefined,
                            order: source.order === "section" ? "ordered" : source.order,
                          })
                        }>
                        <option value="">All sections</option>
                        {album.sections.map((s, i) => (
                          <option value={s.id} key={s.id}>
                            {s.title || "Section " + (i + 1)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Choose unused photos">
                      <select
                        className={field}
                        value={source.order}
                        onChange={(e) => changeSource({ order: e.target.value as Source["order"] })}>
                        <option value="ordered">In album order</option>
                        <option value="shuffle">At random</option>
                        {!source.sectionId && <option value="section">One section per post</option>}
                      </select>
                    </Field>
                  </>
                )}
                <div className="grid grid-cols-2 gap-3">
                  {source.order !== "section" && (
                    <Field label="Photos per post">
                      <select
                        className={field}
                        value={source.size}
                        onChange={(e) => changeSource({ size: +e.target.value })}>
                        {numberOptions(10)}
                      </select>
                    </Field>
                  )}
                  {!fromSelection && (
                    <Field label="Posts to prepare">
                      <select
                        className={field}
                        value={limit}
                        onChange={(e) => {
                          handpick(undefined);
                          posts(+e.target.value);
                        }}>
                        {numberOptions(12)}
                      </select>
                    </Field>
                  )}
                </div>
                <Format format={format} video={setup.video} change={mode} />
                {format === "video" && <p className={soft}>Up to 5 new videos per 24 hours, each up to 30 seconds.</p>}
                <div className="space-y-3 border-t pt-4">
                  <Field label="Workspace">
                    <select
                      className={field}
                      value={workspaceId || ""}
                      onChange={(e) => {
                        const id = e.target.value || null;
                        workspace(id);
                        account(setup.spaces.find((s) => s.id === id)?.accounts[0]?.id || "");
                        choose("draft");
                      }}>
                      {setup.spaces.map((s) => (
                        <option value={s.id || ""} key={s.id || ""}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Account accounts={accounts} id={accountId} change={account} />
                </div>
              </aside>
              <section className="min-w-0 space-y-4 p-5 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xl font-semibold tracking-tight">
                    Your lineup{" "}
                    <span className="ml-1 font-mono text-sm text-muted-foreground">
                      {preview.groups.length} {preview.groups.length === 1 ? "post" : "posts"}
                    </span>
                  </h2>
                  {album && source.order !== "section" && (
                    <Button
                      size="sm"
                      disabled={loading || dirtyFilter}
                      className="ml-auto"
                      variant="outline"
                      onClick={() => pick(true)}>
                      Pick photos
                    </Button>
                  )}
                  {source.order === "shuffle" && (
                    <Button size="sm" variant="outline" onClick={() => changeSource({})}>
                      Shuffle again
                    </Button>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-[1.4fr_1fr]">
                  <Field label={"First post · " + zone}>
                    <Time at={at} zone={zone} change={time} />
                  </Field>
                  <Field label="Frequency">
                    <select className={field} value={days} onChange={(e) => gap(+e.target.value)}>
                      {[1, 2, 3, 4, 5, 6, 7, 14, 30].map((n) => (
                        <option value={n} key={n}>
                          {n === 1 ? "Daily" : n === 7 ? "Weekly" : "Every " + n + " days"}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                {album && (
                  <label className="flex cursor-pointer items-center gap-3 rounded-xl border bg-card px-4 py-3">
                    <Repeat2 size={19} />
                    <span className="flex-1 text-sm font-medium">
                      Keep going with new batches
                      <span className={"block font-normal " + soft}>
                        Skip used photos and wait when the album runs out.
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      className="size-4 cursor-pointer accent-primary"
                      checked={repeat}
                      onChange={(e) => automate(e.target.checked)}
                    />
                  </label>
                )}
                {fromSelection && selection.length !== selected.length && (
                  <p className={soft}>Only ready JPEG, PNG and WebP photos are included.</p>
                )}
                {preview.groups.length > 12 && (
                  <p role="alert">
                    Choose larger batches or select fewer photos. A series can start with up to 12 posts.
                  </p>
                )}
                {manual && (
                  <Button variant="outline" size="sm" onClick={() => handpick(undefined)}>
                    Reset photo picks
                  </Button>
                )}
                {!loading && album && preview.groups.length > 0 && preview.groups.length < limit && (
                  <p className={soft}>
                    Showing {preview.groups.length} of {limit} requested posts.{" "}
                    {manual
                      ? "Pick more photos to fill the remaining dates."
                      : "Try fewer photos per post or broaden the filter."}
                  </p>
                )}
                {loading && <LoaderCircle className="mx-auto my-6 animate-spin" />}
                {!loading && format === "video" && preview.groups.some((group) => group.length < 2) && (
                  <p role="alert" className="text-sm text-amber-400">
                    Each video needs at least two photos. Adjust photos per post or pick different photos.
                  </p>
                )}
                {!loading && preview.groups.length === 0 && !error && (
                  <p className={soft}>No unused photos match. Try another album or clear the photo filter.</p>
                )}
                <div className="space-y-2.5">
                  {preview.groups.slice(0, 12).map((assetIds, i) => (
                    <div
                      key={i}
                      className="flex min-w-0 items-center gap-4 rounded-xl border bg-card p-3 sm:[&_.size-14]:h-20 sm:[&_.size-14]:w-28">
                      <span className="min-w-20 text-xs font-medium sm:min-w-28">
                        {slots ? shortDate(slots[i]) : "Check time"}
                        <span className={"block " + soft}>
                          {format === "video"
                            ? "Video · " + assetIds.length * 2 + "s"
                            : assetIds.length === 1
                              ? "Single photo"
                              : "Carousel · " + assetIds.length}
                        </span>
                      </span>
                      <Strip row={{ assetIds } as Batch} items={preview.items} />
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
          {setup && step === 1 && row && (
            <div className="grid min-h-full grid-cols-1 md:grid-cols-[290px_1fr]">
              <aside className="min-w-0 space-y-4 border-r bg-card p-5">
                <Field label="Series name">
                  <input className={field} value={name} maxLength={80} onChange={(e) => title(e.target.value)} />
                </Field>
                <div className="flex gap-2 overflow-auto md:flex-col">
                  {rows.map((r, i) => (
                    <button
                      type="button"
                      className={cn(
                        "flex shrink-0 cursor-pointer items-center gap-3 rounded-xl border p-2 text-left hover:bg-muted",
                        i === index ? "border-foreground bg-muted/60" : "border-transparent",
                      )}
                      key={i}
                      onClick={() => {
                        focus(i);
                        notice("");
                      }}>
                      <Strip row={{ ...r, assetIds: r.assetIds.slice(0, 1) }} items={preview.items} />
                      <span className="grid gap-1 text-sm font-medium">
                        Post {i + 1}
                        <span className={soft}>{shortDate(r.at)}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {ai && (
                  <div className="grid gap-2 border-t pt-4">
                    <Field label="Caption instructions">
                      <textarea
                        className={field + " h-20 py-2"}
                        value={brief}
                        placeholder="One short sentence, no hashtags"
                        maxLength={400}
                        onChange={(e) => prompt(e.target.value)}
                      />
                    </Field>
                    <Button variant="outline" disabled={busy} onClick={write}>
                      <Sparkles />
                      {rows.some((r) => r.caption) ? "Rewrite all captions" : "Draft all captions"}
                    </Button>
                    <p className={soft}>Uses your photo descriptions.</p>
                  </div>
                )}
              </aside>
              <section className="min-w-0 space-y-4 p-5 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-xl font-semibold">
                    Post {index + 1} <span className="text-muted-foreground">of {rows.length}</span>
                  </h2>
                  <div className="w-52">
                    <Format format={row.format} video={setup.video} change={(format) => patch({ format })} />
                  </div>
                </div>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <Account accounts={accounts} id={row.accountId} change={(accountId) => patch({ accountId })} />
                  <Time at={row.at} zone={zone} change={(at) => patch({ at })} />
                </div>
                <Strip key={index} row={row} items={preview.items} change={(assetIds) => patch({ assetIds })} />
                <div className="flex flex-wrap items-center gap-3">
                  {row.format === "video" ? (
                    <>
                      <Button disabled={row.assetIds.length < 2} onClick={() => openEditor(true)}>
                        Edit in Simple Video
                      </Button>
                      <span className={soft}>{videoLabel(row)}</span>
                      {applied && (
                        <span className="text-sm text-primary" role="status">
                          {applied}
                        </span>
                      )}
                    </>
                  ) : (
                    setup.fitting && (
                      <select
                        aria-label="Photo crop"
                        className={field + " w-auto"}
                        value={row.crop}
                        onChange={(e) => patch({ crop: e.target.value as Batch["crop"] })}>
                        <option value="original">Original dimensions</option>
                        <option value="square">Square · 1:1</option>
                        <option value="portrait">Portrait · 4:5</option>
                      </select>
                    )
                  )}
                  {youtube(row.accountId) && (
                    <select
                      aria-label="YouTube visibility"
                      className={field + " w-auto"}
                      value={row.privacy}
                      onChange={(e) => patch({ privacy: e.target.value as Batch["privacy"] })}>
                      <option value="private">Private</option>
                      <option value="unlisted">Unlisted</option>
                      <option value="public">Public</option>
                    </select>
                  )}
                </div>
                <Field label={youtube(row.accountId) ? "Caption · first line becomes the video title" : "Caption"}>
                  <textarea
                    disabled={busy}
                    className={field + " h-24 py-2"}
                    placeholder="Write a caption…"
                    maxLength={5000}
                    value={row.caption}
                    onChange={(e) => patch({ caption: e.target.value })}
                  />
                </Field>
              </section>
            </div>
          )}
          {step === 2 && (
            <section className="mx-auto max-w-3xl space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xl font-semibold tracking-tight">{name}</h2>
                <span className="flex items-center gap-2 text-sm">
                  <CalendarRange size={16} />
                  {space?.name}
                </span>
              </div>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {(["draft", workspaceId ? "review" : "schedule"] as const).map((a) => (
                  <label
                    key={a}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-4",
                      action === a && "border-foreground ring-1 ring-foreground",
                    )}>
                    <input
                      type="radio"
                      name="delivery"
                      checked={action === a}
                      className="mt-1 cursor-pointer accent-primary"
                      onChange={() => {
                        choose(a);
                        confirm(false);
                      }}
                    />
                    <span className="text-sm font-medium">
                      {a === "draft"
                        ? "Save as drafts"
                        : a === "review"
                          ? "Send for approval"
                          : "Schedule automatically"}
                      <span className={"block font-normal " + soft}>
                        {a === "draft"
                          ? "Edit and schedule each post later."
                          : a === "review"
                            ? "Each post is scheduled automatically when a team approver accepts it."
                            : "Publish at the times below."}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
              <div className="divide-y rounded-xl border bg-card">
                {rows.map((r, i) => {
                  const a = accounts.find((a) => a.id === r.accountId);
                  return (
                    <div key={i} className="flex items-start gap-3 p-3">
                      <div className="max-w-32 sm:max-w-52">
                        <Strip row={r} items={preview.items} />
                      </div>
                      <div className="min-w-0 text-sm">
                        <p className="font-medium">
                          {shortDate(r.at)} · {a?.platform} · {a?.label}
                        </p>
                        <p className={soft}>
                          {r.format === "video" ? videoLabel(r) : r.assetIds.length + " photos · " + r.crop}
                          {youtube(r.accountId) ? " · " + r.privacy : ""}
                        </p>
                        <p className="mt-1 whitespace-pre-wrap break-words">{r.caption || "No caption"}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
              {repeat && (
                <div className="grid gap-2 rounded-xl border bg-card p-4 text-sm">
                  <strong className="flex items-center gap-2">
                    <Repeat2 size={17} /> After these {rows.length} posts
                  </strong>
                  <p>
                    Every {days === 1 ? "day" : days + " days"} from {album?.name} ·{" "}
                    {source.order === "section" ? "one section" : source.size + " unused photos"} · {future?.platform} ·{" "}
                    {future?.label}
                  </p>
                  <p className={soft}>
                    {source.query && <>Only photos matching “{source.query}”. </>}Uses the first post’s format and the
                    last post’s local time ({zone}). Each new batch is prepared one day ahead. Check Series activity for
                    missing photos.
                  </p>
                  {ai && (
                    <label className="flex cursor-pointer items-center gap-2 accent-primary">
                      <input type="checkbox" checked={generate} onChange={(e) => autoCaption(e.target.checked)} />
                      Write a fresh AI caption for each batch
                    </label>
                  )}
                  {generate ? (
                    <input
                      aria-label="Recurring caption instructions"
                      className={field}
                      value={brief}
                      maxLength={400}
                      placeholder="Caption instructions"
                      onChange={(e) => prompt(e.target.value)}
                    />
                  ) : (
                    <input
                      className={field}
                      value={caption}
                      aria-label="Recurring caption"
                      placeholder="Fixed caption for future posts (optional)"
                      maxLength={5000}
                      onChange={(e) => fixed(e.target.value)}
                    />
                  )}
                </div>
              )}
              {(workspaceId || repeat) && (
                <label className="flex cursor-pointer items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    className="mt-1 size-4 shrink-0 cursor-pointer accent-primary"
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  <span>
                    {workspaceId
                      ? "Copy these posts and their media into " + space?.name + " where team members can see them. "
                      : ""}
                    {repeat ? "Continue automatically with future photos until I stop the rule." : ""}
                  </span>
                </label>
              )}
            </section>
          )}
          {step === 3 && setup && (
            <Activity
              busy={busy}
              series={
                activity && !started
                  ? [...series].sort((a, b) => Number(b.id === activity) - Number(a.id === activity))
                  : series
              }
              update={(action, id) => void run(async () => list(await api(action, { id })))}
            />
          )}
        </div>
        {picking && (
          <PickPhotos
            source={source}
            initial={preview.groups.flat().flatMap((id) => preview.items.filter((i) => i.id === id))}
            limit={limit * source.size}
            close={() => pick(false)}
            save={(items) => {
              handpick(items);
              pick(false);
            }}
          />
        )}
        {editor && row && (
          <Suspense
            fallback={
              <p role="status" className="p-3">
                Opening Simple Video…
              </p>
            }>
            <SeriesVideo
              index={index}
              rows={rows}
              items={preview.items}
              close={() => openEditor(false)}
              save={(updated, all) => {
                edit(updated);
                notice(all ? "Saved to all videos" : "Saved to this post");
                openEditor(false);
              }}
            />
          </Suspense>
        )}
        {!slots && (
          <p role="alert" className="px-6 py-2 text-sm text-destructive">
            Choose another time. One of these dates crosses a daylight saving change.
          </p>
        )}
        {error && (
          <p role="alert" className="border-t px-6 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <footer className="flex items-center justify-between gap-2 border-t px-4 py-3 sm:px-6">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              fail("");
              if (step === 0) go(3);
              else if (step === 3) {
                if (started) close();
                else go(0);
              } else go(step - 1);
            }}>
            {step === 0
              ? "My series"
              : step === 3
                ? started
                  ? "Done"
                  : "Create series"
                : step === 1
                  ? "Rebuild"
                  : "Back"}
          </Button>
          {step !== 3 && (
            <Button
              disabled={!setup || busy || !valid || (step === 2 && !!(workspaceId || repeat) && !confirmed)}
              onClick={() => void run(advance)}>
              {busy && <LoaderCircle className="animate-spin" />}
              {step === 0 ? "Edit posts" : step === 1 ? "Review series" : label}
              <ArrowRight />
            </Button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
