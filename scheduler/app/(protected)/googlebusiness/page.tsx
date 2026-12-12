"use client";
import { useEffect, useRef, useState } from "react";

import Link from "next/link";
import Script from "next/script";

import {
  googleBusiness,
  GoogleBusinessError,
  GOOGLE_BUSINESS_SCOPE,
  googleBusinessHandoffSchema,
  googleBusinessRequestSchema,
  type GoogleBusinessHandoff,
  type GoogleBusinessRequest,
  type GoogleBusinessResult,
} from "@simple-post/sdk/googlebusiness";
import { ArrowLeft, ArrowRight, MapPin, Store } from "lucide-react";

import { Navbar } from "@/components/navbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useUiTranslation } from "@/lib/i18n/client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

const clientId = process.env.NEXT_PUBLIC_GOOGLE_BUSINESS_CLIENT_ID;
type Token = { access_token: string; expires_in: number; scope: string; error?: string };
interface IdentityServices {
  initTokenClient(options: {
    client_id: string;
    scope: string;
    include_granted_scopes: false;
    callback: (token: Token) => void;
    error_callback: () => void;
  }): { requestAccessToken: (options: { prompt: "select_account" }) => void };
  revoke(token: string, callback: (response: { successful: boolean }) => void): void;
}
function identity() {
  return (window as Window & { google?: { accounts?: { oauth2?: IdentityServices } } }).google?.accounts?.oauth2;
}

type Write = Extract<GoogleBusinessRequest, { action: "publish" | "reply" }>;
type Location = Extract<GoogleBusinessResult, { action: "locations" }>["locations"][number];
type Task = GoogleBusinessHandoff["action"];
const panel = "rounded-2xl border bg-card p-5 space-y-4 shadow-sm";
const field = "flex min-w-0 flex-col gap-1.5 text-sm font-medium";
const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

function GoogleWorkspace({
  accessToken,
  draft,
  onDisconnect,
}: {
  accessToken: string;
  draft: GoogleBusinessHandoff;
  onDisconnect: () => void;
}) {
  const { t, locale } = useUiTranslation();
  const { copy } = useUiCopy();
  const [account, setAccount] = useState<{ accountId: string; title?: string }>();
  const [location, setLocation] = useState<Location>();
  const [task, setTask] = useState<Task>(draft.action);
  const [data, setData] = useState<GoogleBusinessResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Write>();
  const [cta, setCta] = useState(draft.update?.callToAction?.actionType ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [draftVersion, setDraftVersion] = useState(0);
  const [parent, setParent] = useState<string>();
  const [start, setStart] = useState(dayAgo(10));
  const [end, setEnd] = useState(dayAgo(4));
  const inFlight = useRef(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const tasks: Record<Task, string> = {
    publish: t("createPost"),
    posts: t("posts"),
    performance: t("analytics"),
    reviews: t("gbReviews"),
  };
  const current = account && location ? { accountId: account.accountId, locationId: location.locationId } : null;
  const execute = async (input: GoogleBusinessRequest) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    abort.current = controller;
    try {
      const result = await googleBusiness(accessToken, input, controller.signal);
      if (!controller.signal.aborted) {
        setData(result);
        if (result.action === "publish") setSubmitted(true);
      }
    } catch (error_) {
      if (!controller.signal.aborted) {
        setError(error_ instanceof GoogleBusinessError ? error_.message : t("retry"));
        if (error_ instanceof GoogleBusinessError && error_.uncertain) {
          setData(undefined);
          if (input.action === "publish") setSubmitted(true);
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };
  const load = (cursor?: string) => {
    if (!account) return execute({ action: "accounts", cursor, parentAccountId: parent });
    if (!current) return execute({ action: "locations", accountId: account.accountId, cursor });
    if (task === "performance") return execute({ action: task, ...current, start, end });
    if (task !== "publish") return execute({ action: task, ...current, cursor });
  };
  const review = (request: unknown) => {
    const parsed = googleBusinessRequestSchema.safeParse(request);
    if (!parsed.success) {
      setError(t("gbInvalid"));
      return;
    }
    const input = parsed.data;
    if (input.action === "publish" || input.action === "reply") {
      setError("");
      setPending(input);
    }
  };
  const input = draftVersion === 0 ? draft.update : undefined;
  const selectedReview =
    pending?.action === "reply" && data?.action === "reviews"
      ? data.reviews.find((item) => item.reviewId === pending.reviewId)
      : undefined;
  const when = input?.scheduledTime ? new Date(input.scheduledTime) : undefined;
  const scheduled = when ? new Date(when.getTime() - when.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "";
  return (
    <>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">
              {t("account")} · {account?.title ?? account?.accountId ?? "Google"}
            </p>
            <h2 className="break-words text-lg font-semibold">
              {location?.title ?? (account ? t("gbLocation") : t("accounts"))}
            </h2>
            {location && (
              <p className="text-xs text-muted-foreground">
                {[location.storeCode, location.locationId].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {(account || parent) && (
              <Button
                size="sm"
                disabled={busy}
                variant="outline"
                onClick={() => {
                  setLocation(undefined);
                  setAccount(undefined);
                  setParent(undefined);
                  setData(undefined);
                  setError("");
                }}>
                {t("accounts")}
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={busy} onClick={onDisconnect}>
              {t("disconnect")}
            </Button>
          </div>
        </div>
        {!current && (
          <>
            {data?.action === "accounts" &&
              data.accounts.map((row) => (
                <div key={row.accountId} className="flex flex-wrap items-center gap-2">
                  <Button
                    className="h-auto min-h-11 flex-1 justify-between whitespace-normal"
                    disabled={busy}
                    variant="outline"
                    onClick={() => {
                      setAccount(row);
                      setData(undefined);
                      void execute({ action: "locations", accountId: row.accountId });
                    }}>
                    {row.title} · {row.accountId}
                    <ArrowRight />
                  </Button>
                  {["ORGANIZATION", "USER_GROUP"].includes(row.type ?? "") && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setParent(row.accountId);
                        setData(undefined);
                        void execute({ action: "accounts", parentAccountId: row.accountId });
                      }}>
                      {t("accounts")}
                    </Button>
                  )}
                </div>
              ))}
            {data?.action === "locations" &&
              data.locations.map((row) => (
                <Button
                  key={row.locationId}
                  className="flex h-auto min-h-11 w-full justify-start whitespace-normal"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setLocation(row);
                    setData(undefined);
                    setError("");
                  }}>
                  <MapPin />
                  {[row.title, row.storeCode, row.locationId].filter(Boolean).join(" · ")}
                </Button>
              ))}
            {((data?.action === "accounts" && data.accounts.length === 0) ||
              (data?.action === "locations" && data.locations.length === 0)) && <p>{copy("No data")}</p>}
            <Button disabled={busy} variant={data ? "outline" : "default"} onClick={() => load()}>
              {data ? t("refresh") : account ? t("gbLocation") : t("accounts")}
            </Button>
          </>
        )}
      </section>
      {current && (
        <>
          <nav className="flex flex-wrap gap-2">
            {(Object.keys(tasks) as Task[]).map((value) => (
              <Button
                disabled={busy}
                key={value}
                aria-pressed={task === value}
                variant={task === value ? "default" : "outline"}
                onClick={() => {
                  setTask(value);
                  setData(undefined);
                  setError("");
                }}>
                {tasks[value]}
              </Button>
            ))}
          </nav>
          <form
            key={draftVersion}
            hidden={task !== "publish" || submitted}
            className={panel}
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const get = (name: string) => String(form.get(name) ?? "").trim();
              const date = get("scheduled");
              review({
                action: "publish",
                ...current,
                confirmed: true,
                update: {
                  summary: get("summary"),
                  photoUrl: get("photo") || undefined,
                  languageCode: get("language"),
                  scheduledTime: date ? new Date(date).toISOString() : undefined,
                  callToAction: cta ? { actionType: cta, ...(cta !== "CALL" && { url: get("link") }) } : undefined,
                },
              });
            }}>
            <label className={field}>
              {t("message")}
              <Textarea name="summary" className="min-h-32" required maxLength={1500} defaultValue={input?.summary} />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={field}>
                {t("gbPhoto")}
                <Input name="photo" type="url" placeholder="https://" defaultValue={input?.photoUrl} />
              </label>
              <label className={field}>
                {t("language")}
                <Input required name="language" maxLength={35} defaultValue={input?.languageCode ?? locale} />
              </label>
              <label className={field}>
                {t("gbButton")}
                <NativeSelect value={cta} onChange={(event) => setCta(event.target.value)}>
                  <option value="">—</option>
                  {["BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP", "CALL"].map((item) => (
                    <option key={item} value={item}>
                      {item.replaceAll("_", " ")}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              {cta && cta !== "CALL" && (
                <label className={field}>
                  URL
                  <Input
                    name="link"
                    type="url"
                    required
                    placeholder="https://"
                    defaultValue={input?.callToAction && "url" in input.callToAction ? input.callToAction.url : ""}
                  />
                </label>
              )}
              <label className={field}>
                {t("scheduleAction")} · {copy("Local time")}
                <Input type="datetime-local" name="scheduled" defaultValue={scheduled} />
              </label>
            </div>
            <Button disabled={busy}>{t("preview")}</Button>
          </form>
          {task === "publish" && submitted && (
            <div className={panel}>
              {data?.action === "publish" && (
                <div role="status">
                  <p>
                    {data.post.state ?? t("gbCheck")} · {data.post.postId}
                  </p>
                  {data.post.scheduledTime && <p>{new Date(data.post.scheduledTime).toLocaleString(locale)}</p>}
                  {data.post.url && (
                    <a href={data.post.url} className="underline" target="_blank" rel="noopener noreferrer">
                      {copy("View post")}
                    </a>
                  )}
                </div>
              )}
              <Button
                onClick={() => {
                  setSubmitted(false);
                  setCta("");
                  setDraftVersion((version) => version + 1);
                  setData(undefined);
                  setError("");
                }}>
                {t("createPost")}
              </Button>
            </div>
          )}
          {task !== "publish" && (
            <section className={panel}>
              <div className="flex flex-wrap items-end gap-3">
                {task === "performance" && (
                  <>
                    <label className={field}>
                      {t("gbFrom")}
                      <Input
                        type="date"
                        value={start}
                        onChange={(event) => {
                          setStart(event.target.value);
                          setData(undefined);
                        }}
                      />
                    </label>
                    <label className={field}>
                      {t("gbTo")}
                      <Input
                        type="date"
                        value={end}
                        max={dayAgo(0)}
                        onChange={(event) => {
                          setEnd(event.target.value);
                          setData(undefined);
                        }}
                      />
                    </label>
                  </>
                )}
                <Button disabled={busy} onClick={() => load()}>
                  {data ? t("refresh") : tasks[task]}
                </Button>
              </div>
              {data?.action === "posts" &&
                (data.posts.length === 0 ? (
                  <p>{copy("No data")}</p>
                ) : (
                  data.posts.map((row) => (
                    <article key={row.postId} className="space-y-2 border-t pt-4">
                      <p className="text-sm text-muted-foreground">
                        {row.state} · {row.scheduledTime ?? row.createdAt}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{row.summary}</p>
                      {row.url && (
                        <a className="text-sm underline" href={row.url} target="_blank" rel="noopener noreferrer">
                          {copy("View post")}
                        </a>
                      )}
                    </article>
                  ))
                ))}
              {data?.action === "performance" && <Performance result={data} />}
              {data?.action === "reply" && (
                <div role="status">
                  <p>{data.reply.updatedAt}</p>
                  <p className="whitespace-pre-wrap break-words">{data.reply.text}</p>
                </div>
              )}
              {data?.action === "reviews" && (
                <>
                  <p className="text-sm font-medium">
                    {data.averageRating === undefined ? "" : data.averageRating + " ★ · "}
                    {data.totalReviewCount} {t("gbReviews")}
                  </p>
                  {data.reviews.map((row) => (
                    <article key={row.reviewId} className="space-y-3 border-t pt-4">
                      <p className="font-medium">
                        {row.author} · {"★".repeat(row.stars)}{" "}
                        <time className="text-sm text-muted-foreground">
                          {new Date(row.updatedAt).toLocaleDateString(locale)}
                        </time>
                      </p>
                      <p className="whitespace-pre-wrap break-words">{row.comment}</p>
                      {row.reply && (
                        <blockquote className="whitespace-pre-wrap break-words border-s-2 ps-3 text-sm text-muted-foreground">
                          {row.reply.text}
                        </blockquote>
                      )}
                      <form
                        className="space-y-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          review({
                            action: "reply",
                            ...current,
                            reviewId: row.reviewId,
                            expectedReviewTime: row.updatedAt,
                            expectedReplyTime: row.reply?.updatedAt,
                            text: new FormData(event.currentTarget).get("reply"),
                            confirmed: true,
                          });
                        }}>
                        <Textarea
                          required
                          aria-label={copy("Reply")}
                          name="reply"
                          defaultValue={row.reply?.text}
                          maxLength={4096}
                        />
                        <Button disabled={busy} size="sm" variant="outline">
                          {row.reply ? t("gbReplace") : copy("Reply")}
                        </Button>
                      </form>
                    </article>
                  ))}
                </>
              )}
            </section>
          )}
        </>
      )}
      {data && "nextCursor" in data && data.nextCursor && (
        <Button disabled={busy} variant="outline" onClick={() => load(data.nextCursor)}>
          {copy("Next")}
        </Button>
      )}
      {busy && <p role="status">{t("loading")}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Dialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) setPending(undefined);
        }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {location?.title} · {location?.locationId}
            </DialogTitle>
            <DialogDescription>{t("gbApproval")}</DialogDescription>
          </DialogHeader>
          {pending?.action === "publish" && (
            <>
              <p className="whitespace-pre-wrap break-words">{pending.update.summary}</p>
              <p className="break-all text-sm">{pending.update.photoUrl}</p>
              {pending.update.callToAction && (
                <p className="break-all text-sm">
                  {pending.update.callToAction.actionType}{" "}
                  {"url" in pending.update.callToAction && pending.update.callToAction.url}
                </p>
              )}
              {pending.update.scheduledTime && (
                <p>
                  {new Date(pending.update.scheduledTime).toLocaleString(locale)} · {pending.update.scheduledTime}
                </p>
              )}
            </>
          )}
          {pending?.action === "reply" && (
            <>
              <blockquote className="border-s-2 ps-3 text-sm text-muted-foreground">
                {selectedReview && (
                  <>
                    <p>
                      {selectedReview.author} · {"★".repeat(selectedReview.stars)} · {selectedReview.updatedAt}
                    </p>
                    <p>{selectedReview.comment}</p>
                    {selectedReview.reply && <p className="mt-2">{selectedReview.reply.text}</p>}
                  </>
                )}
              </blockquote>
              <p className="whitespace-pre-wrap break-words">{pending.text}</p>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setPending(undefined)}>
              {t("cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (pending) {
                  setPending(undefined);
                  void execute(pending);
                }
              }}>
              {pending?.action === "reply"
                ? pending.expectedReplyTime
                  ? t("gbReplace")
                  : copy("Reply")
                : pending?.update.scheduledTime
                  ? t("scheduleAction")
                  : copy("Post")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Performance({ result }: { result: Extract<GoogleBusinessResult, { action: "performance" }> }) {
  const { copy } = useUiCopy();
  const { t } = useUiTranslation();
  const days = [...new Set(result.series.flatMap((series) => series.values.map((point) => point.day)))].sort();
  if (days.length === 0) return <p>{copy("No data")}</p>;
  return (
    <div className="overflow-auto">
      <table className="w-full text-sm">
        <caption className="mb-3 text-start text-muted-foreground">{t("gbPerformance")}</caption>
        <thead>
          <tr>
            <th className="p-2 text-start">{t("time")}</th>
            {result.series.map(({ metric }) => (
              <th className="p-2 text-end font-medium" key={metric}>
                {metric.replace("BUSINESS_", "").replaceAll("_", " ").toLowerCase()}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr className="border-t" key={day}>
              <td className="whitespace-nowrap p-2">{day}</td>
              {result.series.map(({ metric, values }) => (
                <td className="p-2 text-end tabular-nums" key={metric}>
                  {values.find((item) => item.day === day)?.count ?? "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function GoogleBusinessPage() {
  const { t } = useUiTranslation();
  const [ready, setReady] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<GoogleBusinessHandoff>();
  const [token, setToken] = useState<Token>();
  const initial = useRef<string | null>(null);
  useEffect(() => {
    initial.current ??= window.location.hash.slice(1);
    const code = initial.current;
    if (!code) {
      setDraft({ action: "publish" });
      return;
    }
    window.history.replaceState(window.history.state, "", window.location.pathname);
    const controller = new AbortController();
    void fetch("/api/connect/googlebusiness", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to open the handoff.");
        const parsed = googleBusinessHandoffSchema.parse(await response.json());
        if (!controller.signal.aborted) setDraft(parsed);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(t("gbExpired"));
      });
    return () => controller.abort();
  }, [t]);
  useEffect(() => {
    if (!token) return;
    const clear = () => setToken(undefined);
    const timer = setTimeout(clear, Math.max(1, Number(token.expires_in) - 5) * 1000);
    window.addEventListener("pagehide", clear);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", clear);
    };
  }, [token]);
  function signIn() {
    const google = identity();
    if (!google || !clientId || signing) return;
    setError("");
    setSigning(true);
    function fail() {
      setSigning(false);
      setError(t("googleFailed"));
    }
    try {
      google
        .initTokenClient({
          client_id: clientId,
          scope: GOOGLE_BUSINESS_SCOPE,
          include_granted_scopes: false,
          callback: (result) => {
            if (
              result.error ||
              !result.access_token ||
              !result.scope?.split(" ").includes(GOOGLE_BUSINESS_SCOPE) ||
              !(Number(result.expires_in) > 0)
            )
              return fail();
            setSigning(false);
            setToken(result);
          },
          error_callback: fail,
        })
        .requestAccessToken({ prompt: "select_account" });
    } catch {
      fail();
    }
  }
  function disconnect() {
    try {
      const oauth = identity();
      if (token && oauth)
        oauth.revoke(token.access_token, (response) => {
          if (!response.successful) setError(t("gbRevoke"));
        });
      else setError(t("gbRevoke"));
    } catch {
      setError(t("gbRevoke"));
    } finally {
      setToken(undefined);
    }
  }
  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-4xl space-y-5 px-5 py-8">
        <Link href="/accounts" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" />
          {t("accounts")}
        </Link>
        <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
          <Store />
          Google Business Profile
        </h1>
        {clientId && (
          <Script
            src="https://accounts.google.com/gsi/client"
            onReady={() => setReady(true)}
            onError={() => setError(t("googleFailed"))}
          />
        )}
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        {token && draft ? (
          <GoogleWorkspace accessToken={token.access_token} draft={draft} onDisconnect={disconnect} />
        ) : (
          <section className={panel}>
            <p>{t("gbNotice")}</p>
            <Button disabled={!clientId || !ready || !draft || signing} onClick={signIn}>
              {signing ? t("loading") : t("continueGoogle")}
            </Button>
            <p>
              <a
                className="text-sm underline"
                href="https://myaccount.google.com/connections"
                target="_blank"
                rel="noopener noreferrer">
                {t("disconnect")} · Google
              </a>
            </p>
          </section>
        )}
      </main>
    </>
  );
}
