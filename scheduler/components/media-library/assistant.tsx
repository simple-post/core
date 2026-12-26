import { useCallback, useEffect, useRef, useState } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, CalendarDays, Ellipsis, Images, MapPin, PanelRightClose, ScanSearch, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetTitle, SheetContent, SheetDescription } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { sourceCopy, type SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { AssistantAnalysis } from "./analysis";
import { ChatMessage, PendingReply } from "./chat-message";
import { useMediaRequest, type Album, type Shelf } from "./client";
import { ReplyText } from "./reply-text";

import type { AssistantFilter } from "./discovery";

type Proposal = {
  status: string;
  summary?: string;
  sections?: { title: string; items: { id: string; name: string; thumbnailUrl: string | null }[] }[];
};
type Conversation = {
  messages: {
    id: string;
    role: string;
    content: string;
    matches?: { jobId: string | null; groups?: string[][]; filterView: boolean };
  }[];
  jobId: string | null;
};

const suggestions = [
  {
    title: sourceCopy("Group by place"),
    icon: MapPin,
    prompt: "Group photos by place and give each section a short name.",
  },
  {
    title: sourceCopy("Sort by date"),
    icon: CalendarDays,
    prompt: "Sort the photos chronologically and group them by day.",
  },
  {
    title: sourceCopy("Find photos"),
    icon: ScanSearch,
    prompt: "Show me photos with similar scenery and explain what they have in common.",
  },
  {
    title: sourceCopy("Tell a story"),
    icon: Images,
    prompt: "Arrange this album as a story. Open with a strong image and group related scenes.",
  },
];
function statusText(copy: SourceCopy, proposal?: Proposal) {
  if (proposal?.summary) return proposal.summary;
  switch (proposal?.status) {
    case "conflict": {
      return copy("The album changed. Ask for a new arrangement.");
    }
    case "cancelled": {
      return copy("The request was cancelled.");
    }
    case "failed":
    case "completed_with_errors": {
      return copy("I couldn’t finish that request. Try again.");
    }
    case "applied": {
      return copy("Changes applied.");
    }
    default: {
      return copy("Looking through your album…");
    }
  }
}
type Props = {
  planner?: React.ReactNode;
  activeFilter?: AssistantFilter;
  onDraft?: (album: Album, groups: string[][], job: string) => Promise<void>;
  onSeries?: () => void;
  onFilter: (match?: AssistantFilter) => void;
  data: Shelf;
  album?: Album;
  refresh: () => void;
  close: () => void;
  userId?: string;
};

export function Assistant(props: Props) {
  const { data, album, close } = props;
  const { copy } = useUiCopy();
  const [target, setTarget] = useState(
    () =>
      props.activeFilter?.albumId ??
      data.albums.find((a) => a.sections.some((s) => s._count.sectionAssets > 0))?.id ??
      data.albums[0]?.id,
  );
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const current = album ?? data.albums.find((a) => a.id === target) ?? data.albums[0];
  const panel = (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold tracking-tight">{copy("Media assistant")}</h2>
          {album ? (
            <p className="truncate text-xs text-muted-foreground">{album.name}</p>
          ) : (
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              {copy("Album")}
              <select
                aria-label={copy("Assistant album")}
                value={current?.id}
                onChange={(e) => {
                  if (props.activeFilter) props.onFilter();
                  setTarget(e.target.value);
                }}
                className="min-w-0 max-w-48 truncate bg-card py-1 text-foreground">
                {data.albums.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {wide ? (
          <Button type="button" size="icon" variant="ghost" aria-label={copy("Close assistant")} onClick={close}>
            <PanelRightClose />
          </Button>
        ) : (
          <span className="w-6" />
        )}
      </header>
      {current && (
        <AssistantAnalysis key={current.id} data={data} albumId={current.id} allMedia={!album} refresh={props.refresh}>
          {props.planner ?? (
            <Chat
              key={current.id}
              {...props}
              onDraft={
                props.onDraft && !current.series
                  ? async (a, g, j) => {
                      await props.onDraft?.(a, g, j);
                      if (!wide) close();
                    }
                  : undefined
              }
              onSeries={
                props.onSeries && !current.series
                  ? () => {
                      if (!wide) close();
                      props.onSeries?.();
                    }
                  : undefined
              }
              album={current}
              onFilter={(match) => {
                props.onFilter(match);
                if (!wide && match) close();
              }}
            />
          )}
        </AssistantAnalysis>
      )}
    </div>
  );
  return wide ? (
    <aside
      aria-label={copy("Media assistant")}
      className="sticky top-20 h-[calc(100dvh-8.25rem)] min-h-0 overflow-hidden rounded-2xl border bg-card shadow-sm motion-safe:animate-in motion-safe:slide-in-from-right-2">
      {panel}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}>
      <SheetContent className="w-full gap-0 bg-card p-0 text-sm sm:max-w-sm">
        <SheetTitle className="sr-only">{copy("Media assistant")}</SheetTitle>
        <SheetDescription className="sr-only">{copy("Ask questions or organize an album")}</SheetDescription>
        {panel}
      </SheetContent>
    </Sheet>
  );
}

function Chat({ data, album, userId, refresh, onFilter, activeFilter, onSeries, onDraft }: Props & { album: Album }) {
  const { copy } = useUiCopy();
  const mediaRequest = useMediaRequest();
  const client = useQueryClient();
  function planFromBrief() {
    type Draft = { settings: { brief: string; source?: { size: number } | null } };
    const unsaved = client.getQueryData<Draft>(["series-unsaved", userId, album.id]);
    const saved = client.getQueryData<{ draft?: Draft }>(["media-library", userId, "studio", album.id, album.version]);
    const settings = (unsaved ?? saved?.draft)?.settings;
    const count = Math.min(12, album.sections.length);
    const size = settings?.source?.size;
    const instruction =
      "Organize this album into " +
      count +
      " social posts. Create one named section per post" +
      (size ? " with about " + size + " photos" : "") +
      ". Use every photo once and at most ten per section. Arrange the story around this series description. ";
    return run("sort", instruction + (settings?.brief || album.name));
  }

  const [draft, setDraft] = useState("");
  const [outgoing, setOutgoing] = useState("");
  const [sending, setSending] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [dismissed, setDismissed] = useState("");
  const openDraft = useCallback(
    async (groups: string[][], job: string) => {
      setError("");
      setSending("series");
      try {
        await onDraft?.(album, groups, job);
      } catch (error_) {
        setError(copy((error_ as Error).message));
      } finally {
        setSending("");
      }
    },
    [album, onDraft, copy],
  );
  const submitted = useRef<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const thread = useQuery({
    queryKey: ["media-conversation", userId, album.id],
    queryFn: () => mediaRequest<Conversation>({ action: "conversation", albumId: album.id }),
    enabled: !!data.consent,
    retry: false,
  });
  const jobId = thread.data?.jobId;
  const preview = useQuery({
    queryKey: ["media-sort", userId, album.id, jobId],
    enabled: !!data.consent && !!jobId && dismissed !== jobId,
    queryFn: () => mediaRequest<Proposal>({ action: "preview", jobId, albumId: album.id }),
    retry: false,
    refetchInterval: (q) => (["queued", "processing"].includes(q.state.data?.status ?? "") ? 2500 : false),
  });
  const pending =
    !!jobId &&
    jobId !== dismissed &&
    !preview.error &&
    (!preview.data || ["queued", "processing"].includes(preview.data.status));
  const messages = thread.data?.messages ?? [];
  const { refetch: reloadThread } = thread;
  useEffect(() => {
    if (preview.data?.status === "answered" && jobId) void reloadThread();
  }, [jobId, preview.data?.status, reloadThread]);
  useEffect(() => {
    // A cached answer must never replace a new view or reapply a cleared filter.
    if (!submitted.current || !data.consent) return;
    const answer = thread.data?.messages.find((m) => m.matches?.jobId === submitted.current);
    if (!answer) return;
    submitted.current = null;
    if (answer.matches?.groups && answer.matches.jobId && onDraft)
      void openDraft(answer.matches.groups, answer.matches.jobId);
    else if (answer.matches?.filterView) onFilter({ albumId: album.id, messageId: answer.id });
  }, [thread.data, album.id, onFilter, data.consent, onDraft, openDraft]);
  const empty = album.sections.every((s) => !s._count.sectionAssets);
  const waiting = pending || (preview.data?.status === "answered" && !!jobId && thread.isFetching);
  const busy = !!sending || waiting;
  const last = messages.at(-1);
  const showOutgoing =
    outgoing && !(last?.role === "user" && last.content === outgoing && jobId === submitted.current && !!jobId);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages.length, jobId, sending, waiting, notice, error]);
  async function run(action: string, prompt = draft.trim()) {
    if (busy) return;
    const typed = action === "sort" && prompt === draft.trim();
    if (action === "sort") {
      setOutgoing(prompt);
      if (typed) setDraft("");
    }
    setSending(action);
    setError("");
    setNotice("");
    try {
      const result = await mediaRequest<{ status?: string; summary?: string; total?: number; jobId?: string }>({
        action,
        albumId: album.id,
        jobId,
        version: album.version,
        prompt,
        ...(action === "consent" ? { enabled: true } : {}),
        ...(action === "analyze" ? { missingOnly: true } : {}),
      });
      if (result.status === "conflict") throw new Error(copy("The album changed. Ask for a new arrangement."));
      if (action === "sort") {
        submitted.current = result.jobId ?? null;
      }
      if (action === "analyze")
        setNotice(
          result.total
            ? copy("Analysis queued for {{count, number}} files.", { count: result.total })
            : copy("No new files to analyze."),
        );
      if (action === "undo") setNotice(result.summary ?? copy("Previous layout restored."));
      if (action === "apply" && result.status !== "applied")
        setNotice(result.summary ?? copy("Ask for a new arrangement."));
      if (action !== "consent") await thread.refetch();
      if (action !== "sort") refresh();
    } catch (error_) {
      if (typed) setDraft((text) => text || prompt);
      setError(copy((error_ as Error).message));
    } finally {
      setOutgoing("");
      setSending("");
    }
  }
  const alert = error && (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  );
  if (!data.consent && album.connected)
    return (
      <p className="p-3 text-sm text-muted-foreground">{copy("Enable AI in Simple Photo to organize this gallery.")}</p>
    );
  if (!data.consent)
    return (
      <div className="space-y-3 p-5">
        <h3 className="font-medium">{copy("Organize photos with AI")}</h3>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {copy(
            "Allow AI providers to analyze photos and sampled video frames for descriptions and sorting. You can change this in Media settings.",
          )}
        </p>
        <Button disabled={busy} onClick={() => run("consent")}>
          {copy("Enable AI")}
        </Button>
        {alert}
      </div>
    );
  const canSend = !busy && !empty && !thread.isPending && !thread.isError && data.ai.configured;
  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4" ref={scroll}>
        {thread.isPending ? (
          <p role="status">{copy("Opening conversation…")}</p>
        ) : thread.isError ? (
          <Button variant="outline" onClick={() => thread.refetch()}>
            {copy("Retry loading chat")}
          </Button>
        ) : data.ai.configured ? (
          empty ? (
            <p className="text-muted-foreground">{copy("Upload photos or choose an album with files to start.")}</p>
          ) : (
            messages.length === 0 &&
            !outgoing &&
            !jobId && (
              <div className="pt-4">
                <h3 className="text-xl font-medium tracking-tight">{copy("What would you like to do?")}</h3>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  {album.series
                    ? copy(
                        "Each section is one post. Tell me how to group your photos, then review the arrangement before applying it.",
                      )
                    : copy("Ask me to find photos for a post series or organize this album.")}
                </p>
                <div className="mt-5 grid grid-cols-2 gap-2">
                  {(album.series
                    ? [
                        {
                          ...suggestions[0],
                          title: sourceCopy("Three per post"),
                          prompt:
                            "Create one section per post with three photos each. Keep related photos together and name each post.",
                        },
                        {
                          ...suggestions[1],
                          title: sourceCopy("Plan from brief"),
                          prompt: planFromBrief,
                        },
                        ...suggestions.slice(0, 2),
                      ]
                    : suggestions
                  ).map(({ title, prompt, icon: Icon }) => (
                    <button
                      type="button"
                      key={title}
                      className="flex min-h-20 flex-col items-start justify-between gap-3 rounded-xl border bg-background p-3 text-left text-xs hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring"
                      disabled={!canSend}
                      onClick={() => (typeof prompt === "function" ? prompt() : run("sort", prompt))}>
                      <Icon className="size-4 text-muted-foreground" />
                      {copy(title)}
                    </button>
                  ))}
                </div>
              </div>
            )
          )
        ) : (
          <p>{copy("AI is unavailable right now.")}</p>
        )}
        <ol className="space-y-4" aria-live="polite">
          {messages.map((m) => (
            <ChatMessage key={m.id} user={m.role === "user"}>
              {m.role === "user" ? m.content : <ReplyText text={m.content} />}
              {m.matches && activeFilter?.messageId === m.id && onSeries && (
                <Button type="button" className="mt-2 flex" size="sm" variant="outline" onClick={onSeries}>
                  <Images className="size-4" />
                  {copy("Use in post series")}
                </Button>
              )}
              {m.matches?.groups && m.matches.jobId && onDraft && (
                <Button
                  disabled={busy}
                  type="button"
                  className="mt-2 flex"
                  size="sm"
                  variant="outline"
                  onClick={() => openDraft(m.matches!.groups!, m.matches!.jobId!)}>
                  {copy("Open series")}
                </Button>
              )}
              {m.matches && !m.matches.groups && (
                <button
                  type="button"
                  className="mt-1 flex cursor-pointer items-center gap-1 text-xs font-medium underline underline-offset-4"
                  onClick={() =>
                    onFilter(activeFilter?.messageId === m.id ? undefined : { albumId: album.id, messageId: m.id })
                  }>
                  <ScanSearch className="size-3.5" />
                  {activeFilter?.messageId === m.id ? copy("Restore previous view") : copy("Show matches")}
                </button>
              )}
            </ChatMessage>
          ))}
          {showOutgoing && <ChatMessage user>{outgoing}</ChatMessage>}
          {(sending === "sort" || waiting) && <PendingReply />}
        </ol>
        {jobId && !pending && jobId !== dismissed && preview.data?.status !== "answered" && (
          <div className="space-y-3">
            {preview.isError ? (
              <Button variant="outline" onClick={() => preview.refetch()}>
                {copy("Retry response")}
              </Button>
            ) : (
              <p role="status" className="leading-relaxed">
                {statusText(copy, preview.data)}
              </p>
            )}
            {preview.data?.status === "ready" && (
              <>
                {preview.data.sections?.map((s, i) => (
                  <div key={i}>
                    <p className="mb-1 text-xs font-medium">
                      {s.title || copy("Main")} · {s.items.length}
                    </p>
                    <div className="flex gap-1 overflow-x-auto">
                      {s.items.map((item) =>
                        item.thumbnailUrl ? (
                          <img
                            key={item.id}
                            alt={item.name}
                            src={item.thumbnailUrl}
                            loading="lazy"
                            className="h-16 w-auto shrink-0 rounded-sm"
                          />
                        ) : (
                          <span key={item.id}>{item.name}</span>
                        ),
                      )}
                    </div>
                  </div>
                ))}
                <Button size="sm" disabled={busy} onClick={() => run("apply")}>
                  {copy("Apply changes")}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDismissed(jobId)}>
                  {copy("Dismiss")}
                </Button>
              </>
            )}
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
        {alert}
      </div>
      <form
        className="border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend && draft.trim()) void run("sort");
        }}>
        <div className="rounded-xl border bg-background p-1 focus-within:border-foreground/40">
          <Textarea
            value={draft}
            aria-label={copy("Message the assistant")}
            placeholder={copy("Find photos or organize this album…")}
            maxLength={2000}
            maxAutoHeight={160}
            rows={2}
            className="min-h-14 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="flex justify-between">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8"
                  aria-label={copy("Assistant actions")}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem className="cursor-pointer" disabled={busy || empty} onSelect={() => run("analyze")}>
                  <ScanSearch />
                  {copy("Analyze missing files")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={busy} onSelect={() => run("undo")}>
                  <Undo2 />
                  {copy("Undo last sort")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="submit"
              className="size-8"
              size="icon"
              disabled={!canSend || !draft.trim()}
              aria-label={copy("Send message")}>
              <ArrowUp />
            </Button>
          </div>
        </div>
      </form>
    </>
  );
}
