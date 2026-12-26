import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react";

import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Check, Eye, Film, Images, Plus, Trash2, Undo2, X } from "lucide-react";

import { AccountSelector } from "@/components/account-selector";
import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { sourceCopy, type SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { dayRows, resize, setGroups, togglePhoto, type DayPlan, type SavedDays } from "@/lib/media-series/days";
import { draftsReady, maxDays, type PlanSummary, type Setup } from "@/lib/media-series/plan";
import { photoLimit } from "@/lib/photo-video/project";
import { cn } from "@/lib/utils";

import { ChatMessage, PendingReply } from "./chat-message";
import { ReplyText } from "./reply-text";
import { api, Photo, field, shortDate, soft, Time, localVideoLabel } from "./series-parts";
import { PreviewVideo } from "./studio";

import type { Item } from "./client";
import type { Prompt } from "./controls";

const Video = lazy(() => import("./series-video"));
const colors = [
  "#69d6fc",
  "#ffb469",
  "#c2a2ff",
  "#70e1ae",
  "#ff96ad",
  "#ffe376",
  "#86aaff",
  "#f8a6e8",
  "#63e5dd",
  "#e5ae8a",
  "#9dd96b",
  "#b0bcca",
];
export type Mark = { day: number; position: number; color: string };
export function seriesStatus(d: SavedDays, status?: PlanSummary, copy: SourceCopy = sourceCopy) {
  if (status?.status === "failed" || status?.pending?.some((p) => p.error)) return copy("Needs attention");
  if (status?.status === "active" && status.pending?.length)
    return copy("Preparing · {{count, number}} left", { count: status.pending.length });
  if (status?.inFlight) return status.action === "review" ? copy("In review") : copy("Scheduled");
  if (status?.hasDrafts) return copy("Drafts ready");
  const stages = d.stages ?? [];
  if (stages.some((s) => s?.includes("failed"))) return copy("Video failed");
  if (stages.includes("rendering")) return copy("Rendering");
  if (stages.some((s) => s === "queued" || s === "importing")) return copy("Preparing video");
  if (stages.includes("ready")) return copy("Video ready");
  return d.runId ? copy("View posts") : copy("Draft");
}
export function usePlanner(
  items: Item[],
  enabled: boolean,
  history: (id: string) => void,
  ai: boolean,
  plans: PlanSummary[],
  confirm: (prompt: Prompt) => void,
) {
  const { copy, locale } = useUiCopy();
  const ctx = useContext(MediaContext);
  const workspaceId = ctx?.workspaceId ?? null;
  const client = useQueryClient();
  const root = ["media-library", ctx?.userId, ctx?.workspaceId];
  const [draft, setDraft] = useState<SavedDays>();
  const [plan, edit] = useState<DayPlan>();
  const [preview, review] = useState(false);
  const [day, focus] = useState(0);
  const dayStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dayStrip.current
      ?.querySelector("button[aria-pressed=true]")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [day, preview]);

  const [video, editor] = useState<number>();
  const [busy, work] = useState("");
  const [error, fail] = useState("");
  const [outgoing, setOutgoing] = useState("");
  const [messages, thread] = useState<string[]>([]);
  const [undo, remember] = useState<DayPlan>();
  const [prompt, setPrompt] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const dirty = !!draft && draft.plan !== plan;
  const list = useQuery({
    queryKey: [...root, "day-list"],
    queryFn: () => api<SavedDays[]>("dayList", { workspaceId }),
    enabled: enabled && !!ctx?.userId,
    refetchInterval: (q) =>
      q.state.data?.some((d) => d.stages?.some((s) => s && ["importing", "queued", "rendering"].includes(s)))
        ? 4000
        : draft
          ? 10_000
          : false,
  });
  const rendering = useIsFetching({ queryKey: ["series-render", ctx?.userId, workspaceId] });
  const drafts: SavedDays[] = (Array.isArray(list.data) ? list.data : []).map((d) =>
    rendering
      ? {
          ...d,
          stages: d.plan.rows.map(
            (r, i) =>
              d.stages?.[i] ??
              (r.format === "video" &&
              client.isFetching({ queryKey: ["series-render", ctx?.userId, workspaceId, r.assetIds, r.cut, r.motion] })
                ? "importing"
                : null),
          ),
        }
      : d,
  );
  const latest = drafts.find((d) => d.id === draft?.id);
  const setup = useQuery({
    queryKey: [...root, "day-setup"],
    queryFn: () => api<Setup>("setup", { workspaceId }),
    enabled: !!draft,
  });
  const stale = !!latest && !!draft && latest.revision > draft.revision;
  useEffect(() => {
    if (stale && latest && !dirty && !busy && video === undefined) {
      setDraft(latest);
      thread(latest.messages ?? []);
      edit(latest.plan);
      remember(undefined);
      focus((i) => Math.min(i, latest.plan.rows.length - 1));
    }
  }, [stale, latest, dirty, busy, video]);
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages, busy]);
  function open(next?: SavedDays) {
    setDraft(next);
    edit(next?.plan);
    focus(0);
    review(false);
    editor(undefined);
    thread(next?.messages ?? []);
    setOutgoing("");
    setPrompt("");
    remember(undefined);
    fail("");
    if (next) void list.refetch();
  }
  function change(next: DayPlan) {
    if (busy) return;
    remember(plan);
    edit(next);
    fail("");
  }
  async function save(action = plan?.action) {
    if (!draft || !plan || !action || (!dirty && action === plan.action)) return draft;
    const saved = await api<SavedDays>("daySave", {
      workspaceId,
      id: draft.id,
      revision: draft.revision,
      plan: { ...plan, action },
    });
    setDraft(saved);
    edit(saved.plan);
    void list.refetch();
    return saved;
  }
  async function run(label: string, fn: () => Promise<void>) {
    work(label);
    fail("");
    try {
      await fn();
      return true;
    } catch (error_) {
      fail(copy((error_ as Error).message));
      return false;
    } finally {
      work("");
    }
  }
  async function leave() {
    if (busy) return false;
    if (
      dirty &&
      !(await run(copy("Saving…"), async () => {
        await save();
      }))
    )
      return false;
    open();
    return true;
  }
  const markers = new Map<string, Mark>();
  plan?.rows.forEach((row, i) =>
    row.assetIds.forEach((id, j) => markers.set(id, { day: i, position: j + 1, color: colors[i % colors.length] })),
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  const sections = preview
    ? plan?.rows.map((row, i) => ({
        id: String(i),
        title:
          row.format === "video"
            ? copy("Day {{day, number}} · Video", { day: i + 1 })
            : copy("Day {{day, number}}", { day: i + 1 }),
        files: row.format === "video" ? [] : row.assetIds.flatMap((id) => byId.get(id) ?? []),
      }))
    : undefined;
  if (!draft || !plan)
    return {
      drafts,
      open,
      leave,
      active: false as const,
      listError: list.error ? copy(list.error.message) : undefined,
    };
  const current = plan;
  const active = draft;
  const rows = dayRows(plan);
  const status = plans.find((p) => p.id === draft.runId);
  const processing = status?.status === "active" && !!status.pending?.length;
  const count = plan.rows.length;
  const videoCount = rows.filter((r) => r.format === "video").length;
  const assigned = plan.rows.reduce((n, r) => n + r.assetIds.length, 0);
  const waiting = plan.rows.some((r) => r.assetIds.some((id) => !byId.has(id)));
  const empty = plan.rows.findIndex((r) => r.assetIds.length === 0);
  function select(id: string) {
    const target = preview ? (markers.get(id)?.day ?? day) : day;
    try {
      change(togglePhoto(current, target, id));
    } catch (error_) {
      fail(copy((error_ as Error).message));
    }
  }
  function patch(i: number, values: Partial<DayPlan["rows"][number]>) {
    change({ ...current, rows: current.rows.map((r, j) => (i === j ? { ...r, ...values } : r)) });
  }
  function pick(i: number) {
    focus(i);
    review(false);
    fail("");
    top.current?.scrollIntoView?.({ block: "start" });
  }
  function removeDays(target: number | "empty") {
    if (active.runId || busy) return;
    const kept = current.rows.filter((row, i) => (target === "empty" ? row.assetIds.length > 0 : i !== target));
    if (kept.length === 0 || kept.length === count) return;
    change({ ...current, rows: kept });
    const earlier = current.rows.slice(0, day).filter((row) => kept.includes(row)).length;
    focus(Math.min(earlier, kept.length - 1));
  }
  function submit() {
    if (!prompt.trim() || busy) return;
    const request = prompt.trim();
    setPrompt("");
    setOutgoing(request);
    void run(copy("Choosing photos…"), async () => {
      const result = await api<{ plan: DayPlan; answer: string; saved?: SavedDays }>("dayAgent", {
        draft: { id: active.id, revision: active.revision },
        workspaceId,
        plan: current,
        focus: day + 1,
        prompt: request,
        allowDayRemoval: !active.runId,
        previous: messages.slice(-12).map((m) => m.slice(0, 2000)),
      });
      if (
        JSON.stringify(result.plan.rows.map((r) => r.assetIds)) !== JSON.stringify(current.rows.map((r) => r.assetIds))
      ) {
        if (active.runId && result.plan.rows.length < current.rows.length)
          throw new Error(copy("Scheduled days cannot be removed here."));
        change(result.plan);
        focus((i) => Math.min(i, result.plan.rows.length - 1));
      }
      const saved = result.saved;
      if (saved) {
        setDraft(saved);
        edit(saved.plan);
        client.setQueryData<SavedDays[]>([...root, "day-list"], (old) =>
          old?.map((item) => (item.id === saved.id && item.revision < saved.revision ? saved : item)),
        );
        void list.refetch();
      }
      thread(saved?.messages ?? [...messages, request, result.answer]);
    }).then((ok) => {
      setOutgoing("");
      if (!ok) setPrompt(request);
    });
  }
  const chat = ai ? (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-4 overflow-auto p-4 text-sm" aria-live="polite">
        {messages.length === 0 && !outgoing && (
          <div className="mt-4">
            <h3 className="font-medium">{copy("Choose photos by day")}</h3>
            <p className="mt-2 text-muted-foreground">
              {copy("Try “Day 1, pick castle photos. Day 2, show the train journey.”")}
            </p>
            <button
              type="button"
              className="mt-4 cursor-pointer rounded-xl border p-3 text-left hover:bg-muted"
              onClick={() => setPrompt("Fill the empty days with a varied story in album order. Keep my picks.")}>
              {copy("Fill empty days in album order")}
            </button>
          </div>
        )}
        <ol className="space-y-4">
          {messages.map((m, i) => (
            <ChatMessage key={i} user={i % 2 === 0}>
              {i % 2 === 0 ? m : <ReplyText text={m} />}
            </ChatMessage>
          ))}
          {outgoing && (
            <>
              <ChatMessage user>{outgoing}</ChatMessage>
              <PendingReply />
            </>
          )}
        </ol>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div ref={end} />
      </div>
      <div className="border-t p-3">
        <p className={soft}>
          {copy("Day {{day, number}} of {{total, number}}", { day: day + 1, total: count })} ·{" "}
          {copy("{{count, number}} photos selected", { count: assigned })}
        </p>
        <div className="mt-2 rounded-xl border bg-background p-2 focus-within:ring-1">
          <textarea
            aria-label={copy("Message the assistant")}
            className="min-h-16 w-full resize-none outline-none"
            value={prompt}
            maxLength={2000}
            placeholder={copy("Tell me what to pick for each day…")}
            disabled={!!busy}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="flex justify-end">
            <Button
              size="icon"
              className="size-8"
              aria-label={copy("Send message")}
              disabled={!!busy || !prompt.trim()}
              onClick={submit}>
              <ArrowUp />
            </Button>
          </div>
        </div>
      </div>
    </div>
  ) : (
    <p className="p-4 text-sm text-muted-foreground">
      {copy("Enable AI analysis for this album to ask the assistant to choose photos.")}
    </p>
  );
  async function schedule(action: DayPlan["action"]) {
    await run(copy("Saving…"), async () => {
      const saved = await save(action);
      if (!saved) return;
      const queued = await api<SavedDays>("daySchedule", { workspaceId, id: saved.id, revision: saved.revision });
      open();
      void list.refetch();
      void client.invalidateQueries({ queryKey: [...root, "series-notice"] });
      history(queued.runId!);
    });
  }
  function confirmDelete() {
    const { id, revision, runId } = active;
    confirm({
      title: copy("Delete series?"),
      description: runId
        ? copy(
            "This permanently deletes “{{name}}” and its day selections. The individual draft posts will stay in Drafts. Your album and photos will stay unchanged.",
            { name: current.name },
          )
        : copy(
            "This permanently deletes “{{name}}” and its day selections. Your album and photos will stay unchanged.",
            { name: current.name },
          ),
      label: copy("Delete series"),
      save: async () => {
        const queryKey = [...root, "day-list"];
        const statusKey = [...root, "series-notice"];
        try {
          await api("dayDelete", { workspaceId, id, revision });
        } catch (error) {
          void list.refetch();
          void client.invalidateQueries({ queryKey: statusKey });
          throw error;
        }
        // Leave without autosaving the abandoned selections.
        open();
        await Promise.all([client.cancelQueries({ queryKey }), client.cancelQueries({ queryKey: statusKey })]);
        client.setQueryData<SavedDays[]>(queryKey, (old) => old?.filter((d) => d.id !== id));
        if (runId) client.setQueryData<PlanSummary[]>(statusKey, (old) => old?.filter((s) => s.id !== runId));
        void list.refetch();
        void client.invalidateQueries({ queryKey: statusKey });
      },
    });
  }
  const blocked = plan.accountIds.length === 0 || empty !== -1 || waiting || stale || processing;
  const bar = (
    <>
      <div ref={top} className="scroll-mt-24" />
      <div className="sticky top-16 z-10 -mx-1 mb-3 border-b bg-card px-1 pb-2">
        <div className="flex flex-wrap items-center gap-1 py-1">
          <div className="mr-auto flex min-w-0 items-center gap-2 max-sm:basis-full">
            <strong className="min-w-0 truncate">{plan.name}</strong>
            {status && (
              <button type="button" className="cursor-pointer text-xs underline" onClick={() => history(status.id)}>
                {seriesStatus(draft, status, copy)}
              </button>
            )}
            {busy && (
              <span role="status" className={soft}>
                {busy}
              </span>
            )}
          </div>
          {(!draft.runId || draftsReady(status)) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={copy("Delete series")}
              title={copy("Delete series")}
              disabled={!!busy || stale}
              className="mr-auto border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive max-sm:size-9 max-sm:px-0 sm:mr-1"
              onClick={confirmDelete}>
              <Trash2 />
              <span className="hidden sm:inline">{copy("Delete")}</span>
            </Button>
          )}
          {undo && (
            <Button
              aria-label={copy("Undo selection")}
              title={copy("Undo last edit")}
              variant="ghost"
              size="icon"
              className="size-8"
              disabled={!!busy}
              onClick={() => {
                edit(undo);
                focus(Math.min(day, undo.rows.length - 1));
                remember(undefined);
                fail("");
              }}>
              <Undo2 />
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={!dirty || !!busy}
            onClick={() =>
              run(copy("Saving…"), async () => {
                await save();
              })
            }>
            {dirty ? copy("Save") : copy("Saved")}
          </Button>
          <Button
            size="sm"
            variant={preview ? "outline" : "default"}
            disabled={!!busy}
            onClick={() => {
              review(!preview);
              top.current?.scrollIntoView?.({ block: "start" });
            }}>
            {preview ? <Images /> : <Eye />}
            {preview ? copy("All photos") : copy("Preview")}
          </Button>
          <Button
            className="size-8"
            variant="ghost"
            size="icon"
            aria-label={copy("Save and close series")}
            disabled={!!busy}
            onClick={leave}>
            <X />
          </Button>
        </div>
        {!preview && (
          <div ref={dayStrip} className="flex gap-2 overflow-x-auto py-1">
            {rows.map((row, i) => (
              <button
                type="button"
                key={i}
                aria-pressed={i === day}
                disabled={!!busy}
                onClick={(event) => {
                  focus(i);
                  event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" });
                }}
                className="min-w-28 cursor-pointer rounded-xl border px-2 py-2 text-left sm:min-w-32 sm:px-3"
                style={{
                  borderColor: i === day ? colors[i % colors.length] : undefined,
                  backgroundColor: i === day ? colors[i % colors.length] + "16" : undefined,
                }}>
                <span className="flex items-center gap-2 text-xs font-semibold">
                  <span className="size-2.5 rounded-full" style={{ background: colors[i % colors.length] }} />
                  {copy("Day {{day, number}}", { day: i + 1 })}
                  <span className="ml-auto font-mono">
                    {row.format === "video" ? (
                      <Film className="size-4" aria-label={copy("Video")} />
                    ) : (
                      row.assetIds.length
                    )}
                  </span>
                </span>
                <span className="mt-1 block whitespace-nowrap text-xs text-muted-foreground">
                  {shortDate(row.at, plan.zone, locale)}
                </span>
              </button>
            ))}
            {count < maxDays && (
              <Button
                variant="outline"
                aria-label={copy("Add day")}
                className="my-auto"
                disabled={!!busy}
                onClick={() => {
                  try {
                    change(resize(plan, count + 1));
                    focus(count);
                  } catch {
                    fail(copy("Choose a valid time first."));
                  }
                }}>
                <Plus />
                {copy("Day")}
              </Button>
            )}
          </div>
        )}
        {!preview && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="mr-auto">
              {copy("Click to add or move photos to Day {{day, number}}. Click again to remove.", { day: day + 1 })}
            </span>
            {rows[day]?.assetIds.length > 0 && (
              <button
                type="button"
                disabled={!!busy}
                className="cursor-pointer underline"
                onClick={() =>
                  change(
                    setGroups(
                      plan,
                      rows.map((r, i) => (i === day ? [] : r.assetIds)),
                    ),
                  )
                }>
                {copy("Clear day")}
              </button>
            )}
            {!draft.runId && count > 1 && !busy && (
              <button type="button" className="cursor-pointer underline" onClick={() => removeDays(day)}>
                {copy("Remove day")}
              </button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {stale && dirty && (
          <Button variant="outline" size="sm" onClick={() => open(latest)}>
            {copy("Discard local edits and load newer selections")}
          </Button>
        )}
      </div>
      {preview && (
        <fieldset disabled={!!busy} className="mb-5 grid min-w-0 gap-3 border-b pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="mr-auto">{copy("Post to")}</strong>
            <Button
              variant="outline"
              onClick={() => schedule("draft")}
              disabled={blocked || !!(draft.runId && status?.action === "schedule")}>
              {copy("Save drafts")}
            </Button>
            <Button onClick={() => schedule(workspaceId ? "review" : "schedule")} disabled={blocked}>
              {workspaceId
                ? copy("Send for approval")
                : draft.runId && status?.action === "schedule"
                  ? copy("Reschedule")
                  : copy("Schedule")}
              <Check />
            </Button>
          </div>
          <AccountSelector
            compact
            layout="row"
            maxSelections={20}
            workspaceId={workspaceId}
            selectedAccountIds={plan.accountIds}
            onSelectionChange={(accountIds) => change({ ...plan, accountIds })}
          />
          {ai && plan.accountIds.length > 0 && empty === -1 && rows.some((r) => !r.caption.trim()) && (
            <Button
              variant="outline"
              size="sm"
              className="w-fit"
              onClick={() =>
                run(copy("Drafting captions…"), async () => {
                  const missing = rows.filter((r) => !r.caption.trim());
                  const { captions } = await api<{ captions: string[] }>("captions", {
                    workspaceId,
                    rows: missing,
                    brief: plan.name,
                  });
                  let n = 0;
                  change({
                    ...plan,
                    rows: plan.rows.map((r) => (r.caption.trim() ? r : { ...r, caption: captions[n++] ?? "" })),
                  });
                })
              }>
              {copy("Draft missing captions")}
            </Button>
          )}
          <span className={soft}>
            {waiting
              ? copy("Some photos are still loading or unavailable.")
              : empty === -1
                ? plan.accountIds.length === 0
                  ? copy("Select an account to continue.")
                  : [
                      copy("{{count, number}} posts", { count }),
                      videoCount
                        ? copy("{{count, number}} videos", { count: videoCount })
                        : copy("{{count, number}} photos", { count: assigned }),
                      plan.zone,
                    ].join(" · ")
                : copy("Choose photos for Day {{day, number}}.", { day: empty + 1 })}
            {!active.runId && assigned > 0 && empty !== -1 && (
              <button
                type="button"
                className="ml-2 cursor-pointer text-foreground underline underline-offset-4"
                onClick={() => removeDays("empty")}>
                {copy("Remove empty days")}
              </button>
            )}
          </span>
        </fieldset>
      )}
      {video !== undefined && (
        <Suspense fallback={<p role="status">{copy("Opening video editor…")}</p>}>
          <Video
            index={video}
            rows={rows.map((r, i) => (i === video ? { ...r, format: "video" as const } : r))}
            items={items}
            close={() => editor(undefined)}
            save={async (next) => {
              change({ ...plan, rows: next });
              editor(undefined);
            }}
          />
        </Suspense>
      )}
    </>
  );
  function controls(key: string) {
    const index = Number(key),
      row = rows[index];
    if (!row) return null;
    const ready =
      row.assetIds.length >= 2 &&
      row.assetIds.length <= photoLimit &&
      row.assetIds.every((id) => byId.get(id)?.url || byId.get(id)?.thumbnailUrl);
    const cover = byId.get(row.assetIds[0]);
    // More photos than a video supports is explained next to the button.
    const videoBlocked = ready
      ? ""
      : row.assetIds.length < 2
        ? copy("Choose 2 to {{count, number}} photos to create a video.", { count: photoLimit })
        : row.assetIds.length > photoLimit
          ? ""
          : copy("Photos are still loading or unavailable.");
    const stage =
      JSON.stringify(latest?.plan.rows[index]) === JSON.stringify(current.rows[index]) ? latest?.stages?.[index] : null;
    return (
      <fieldset disabled={!!busy} className="mb-3 grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Time at={row.at} zone={current.zone} change={(at) => patch(index, { at })} />
          <Button size="sm" variant="outline" onClick={() => pick(index)}>
            {copy("Choose photos")}
          </Button>
          {setup.data?.video && (
            <Button
              size="sm"
              variant="outline"
              disabled={!ready}
              aria-describedby={ready ? undefined : "video-reason-" + key}
              onClick={() => editor(index)}>
              <Film />
              {row.format === "video" ? copy("Edit video") : copy("Create video")}
            </Button>
          )}
          {!ready && setup.data?.video && (
            <span id={"video-reason-" + key} className={soft}>
              {videoBlocked || copy("Video supports up to {{count, number}} photos.", { count: photoLimit })}
            </span>
          )}
          {row.format === "video" && (
            <>
              <Button variant="ghost" size="sm" onClick={() => patch(index, { format: "photos", cut: undefined })}>
                {copy("Use photos")}
              </Button>
              {setup.data?.spaces.some((s) =>
                s.accounts.some((a) => a.platform === "youtube" && current.accountIds.includes(a.id)),
              ) && (
                <select
                  aria-label={copy("YouTube visibility")}
                  className={cn(field, "w-auto")}
                  value={row.privacy}
                  onChange={(e) => patch(index, { privacy: e.target.value as typeof row.privacy })}>
                  <option value="private">{copy("Private")}</option>
                  <option value="unlisted">{copy("Unlisted")}</option>
                  <option value="public">{copy("Public")}</option>
                </select>
              )}
            </>
          )}
          {!active.runId && count > 1 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              aria-label={copy("Remove day {{day, number}}", { day: index + 1 })}
              onClick={() => removeDays(index)}>
              <Trash2 />
              {copy("Remove day")}
            </Button>
          )}
        </div>
        {row.format === "video" && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/40 p-3">
            {cover && <Photo item={cover} className="h-24 w-16 rounded-lg object-cover" />}
            <div className="mr-auto text-sm">
              <strong className="flex items-center gap-2">
                <Film className="size-4" />
                {localVideoLabel(row, copy)}
              </strong>
              <p className={soft}>
                {copy("Posts as one video from {{count, number}} photos.", { count: row.assetIds.length })}
              </p>
            </div>
            <PreviewVideo
              key={JSON.stringify([row.assetIds, row.cut, row.motion])}
              row={row}
              workspaceId={workspaceId}
              busy={!!busy}
              stage={stage}
            />
          </div>
        )}
        <textarea
          className={field + " h-auto py-2"}
          rows={2}
          placeholder={copy("Write a caption…")}
          aria-label={copy("Day {{day, number}} caption", { day: index + 1 })}
          value={row.caption}
          maxLength={5000}
          onChange={(e) => patch(index, { caption: e.target.value })}
        />
      </fieldset>
    );
  }
  return {
    active: true as const,
    bar,
    chat,
    markers,
    sections,
    select,
    controls: preview ? controls : undefined,
    leave,
    open,
    drafts,
    day,
    busy,
    draft: active,
    preview,
  };
}
