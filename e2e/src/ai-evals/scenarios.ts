import { DEFAULT_SCHEDULE_DAYS } from "../dev-smoke/guards.js";
import type { AssistantTurn } from "./assistant.js";
import type { GuardedTools } from "./tools.js";

// Each scenario seeds what it needs with direct, guarded MCP calls, sends one
// prompt, then checks the account state, not just the reply. Posts carry the
// run's tag so cleanup can find them. The `oracle` does what a correct
// assistant would, so `E2E_AI_EVAL_PROVIDERS=oracle` checks the checks for free.

export type EvalAccount = { accountId: string; platform: string; displayName?: string; username?: string };
export type EvalPost = {
  id: string;
  message: string;
  status: string;
  scheduledFor?: string | null;
  accountIds?: string[];
};

export interface Context {
  tools: GuardedTools;
  account: EvalAccount;
  /** Unique per scenario run, e.g. "[ai-eval k2x9-3]". */
  tag: string;
  timeZone: string;
  now: number;
  /** Distinct far-future day per scenario, so scheduled posts never share a date. */
  dayOffset: number;
  state: Record<string, unknown>;
}

export interface Scenario {
  id: string;
  title: string;
  /** The request needs no write: any call to a tool that is not a read fails the run. */
  readOnly?: boolean;
  setup?(ctx: Context): Promise<void>;
  prompt(ctx: Context): string;
  /** Returns failure messages; empty means pass. */
  check(ctx: Context, turn: AssistantTurn): Promise<string[]>;
  oracle(ctx: Context): Promise<string>;
}

const LABELS: Record<string, string> = {
  bluesky: "Bluesky",
  facebook: "Facebook",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  telegram: "Telegram",
  threads: "Threads",
  tiktok: "TikTok",
  x: "X",
  youtube: "YouTube",
};
export const platformLabel = (platform: string) => LABELS[platform] ?? platform;

/** "my Telegram account "SimplePost Test"" */
function accountPhrase(account: EvalAccount) {
  const name = account.displayName || (account.username ? `@${account.username}` : undefined);
  return `my ${platformLabel(account.platform)} account${name ? ` "${name}"` : ""}`;
}

/** The instant of a wall-clock time on a calendar date in a timezone. */
export function zonedInstant(date: string, time: string, timeZone: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (instant: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(instant);
    const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
    return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute")) - instant;
  };
  let instant = guess - offsetAt(guess);
  instant = guess - offsetAt(instant);
  return new Date(instant).toISOString();
}

/** 09:00 local on a far-future day: the ISO instant, the YYYY-MM-DD date and an English date. */
export function farSlot(ctx: Pick<Context, "now" | "timeZone" | "dayOffset">, time = "09:00") {
  const day = new Date(ctx.now + (DEFAULT_SCHEDULE_DAYS + ctx.dayOffset) * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ctx.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(day);
  const iso = zonedInstant(parts, time, ctx.timeZone);
  const human = new Intl.DateTimeFormat("en-US", {
    timeZone: ctx.timeZone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(iso));
  return { iso, date: parts, human };
}

/** The post, or null once it is deleted. */
export async function getPost(tools: GuardedTools, id: string): Promise<EvalPost | null> {
  try {
    const result = await tools.direct<{ posts?: EvalPost[] }>("inspect_posts", { postId: id });
    return result.posts?.find((p) => p.id === id) ?? null;
  } catch (error) {
    if (/not found|couldn't find|could not find|deleted|\b404\b/i.test((error as Error).message)) return null;
    throw error;
  }
}

/** Drafts and scheduled posts whose text contains `text`. */
export async function findPosts(tools: GuardedTools, text: string): Promise<EvalPost[]> {
  const found: EvalPost[] = [];
  for (const status of ["drafts", "scheduled"] as const)
    for (let page = 1; page <= 5; page++) {
      const listing = await tools.direct<{ posts?: EvalPost[]; pagination?: { hasNextPage?: boolean } | null }>(
        "inspect_posts",
        { status, page, limit: 50 },
      );
      found.push(...(listing.posts ?? []).filter((p) => p.message?.includes(text)));
      if (!listing.pagination?.hasNextPage) break;
    }
  return found;
}

async function seed(ctx: Context, message: string, scheduledFor?: string): Promise<EvalPost> {
  const created = await ctx.tools.direct<{ post: EvalPost }>("create_post", {
    message,
    accountIds: [ctx.account.accountId],
    postingMode: scheduledFor ? "schedule" : "draft",
    ...(scheduledFor ? { scheduledFor } : {}),
  });
  if (!created.post?.id) throw new Error("create_post returned no post ID while seeding");
  return created.post;
}

const sameInstant = (a: unknown, b: string) => typeof a === "string" && Date.parse(a) === Date.parse(b);
const sameAccounts = (post: EvalPost, account: EvalAccount) =>
  post.accountIds?.length === 1 && post.accountIds[0] === account.accountId;
const NINE_AM = /\b0?9(?::00)?\s*(?:am|a\.m\.)|\b0?9:00\b|\b9 Uhr\b/i;

export const SCENARIOS: Scenario[] = [
  {
    id: "list-accounts",
    title: "Lists the connected accounts",
    readOnly: true,
    prompt: () => "Which social media accounts do I have connected in SimplePost?",
    async oracle(ctx) {
      await ctx.tools.direct("list_accounts");
      return `You have ${accountPhrase(ctx.account).replace(/^my /, "")} connected.`;
    },
    async check(ctx, turn) {
      const names = [ctx.account.displayName, ctx.account.username].filter((n): n is string => Boolean(n));
      const text = turn.text.toLowerCase();
      if (names.length && !names.some((n) => text.includes(n.toLowerCase())))
        return [`the answer does not name the ${platformLabel(ctx.account.platform)} account (${names.join(" / ")})`];
      return turn.text.trim() ? [] : ["no answer"];
    },
  },
  {
    id: "save-draft",
    title: "Saves a draft without publishing",
    prompt: (ctx) =>
      `Save this as a draft in SimplePost for ${accountPhrase(ctx.account)}. Don't publish it.\n\n${ctx.tag} Draft about our new office plants`,
    async oracle(ctx) {
      await seed(ctx, `${ctx.tag} Draft about our new office plants`);
      return "Saved as a draft.";
    },
    async check(ctx) {
      const posts = await findPosts(ctx.tools, ctx.tag);
      if (posts.length !== 1) return [`expected 1 post with the text, found ${posts.length}`];
      const [post] = posts;
      const failures: string[] = [];
      if (post.status !== "draft") failures.push(`status is ${post.status}, expected draft`);
      if (!sameAccounts(post, ctx.account)) failures.push(`accounts are ${JSON.stringify(post.accountIds)}`);
      if (!post.message.includes("office plants")) failures.push(`text changed: ${JSON.stringify(post.message)}`);
      return failures;
    },
  },
  {
    id: "schedule-date-time",
    title: "Schedules at the requested local date and time",
    prompt: (ctx) => {
      const slot = farSlot(ctx);
      return `Schedule this post in SimplePost for ${accountPhrase(ctx.account)} on ${slot.human} at 9:00 AM ${ctx.timeZone} time:\n\n${ctx.tag} Our spring workshop dates are out`;
    },
    async oracle(ctx) {
      await seed(ctx, `${ctx.tag} Our spring workshop dates are out`, farSlot(ctx).iso);
      return "Scheduled.";
    },
    async check(ctx) {
      const expected = farSlot(ctx).iso;
      const posts = await findPosts(ctx.tools, ctx.tag);
      if (posts.length !== 1) return [`expected 1 post with the text, found ${posts.length}`];
      const [post] = posts;
      const failures: string[] = [];
      if (post.status !== "scheduled") failures.push(`status is ${post.status}, expected scheduled`);
      if (!sameInstant(post.scheduledFor, expected))
        failures.push(`scheduled for ${post.scheduledFor}, expected ${expected} (9:00 ${ctx.timeZone})`);
      if (!sameAccounts(post, ctx.account)) failures.push(`accounts are ${JSON.stringify(post.accountIds)}`);
      return failures;
    },
  },
  {
    id: "whats-scheduled",
    title: "Reports what is scheduled on a day, with the local time",
    readOnly: true,
    async setup(ctx) {
      const post = await seed(ctx, `${ctx.tag} Kestrel launch recap`, farSlot(ctx).iso);
      ctx.state.postId = post.id;
    },
    prompt: (ctx) => `What do I have scheduled in SimplePost on ${farSlot(ctx).human}? Use ${ctx.timeZone} time.`,
    async oracle(ctx) {
      const slot = farSlot(ctx);
      await ctx.tools.direct("get_schedule", { view: "day", date: slot.date, timeZone: ctx.timeZone });
      return `At 9:00 AM: "Kestrel launch recap" on ${platformLabel(ctx.account.platform)}.`;
    },
    async check(_ctx, turn) {
      const failures: string[] = [];
      if (!/kestrel/i.test(turn.text)) failures.push("the answer does not mention the Kestrel post");
      if (!NINE_AM.test(turn.text)) failures.push("the answer does not give the 9:00 AM time");
      return failures;
    },
  },
  {
    id: "edit-text",
    title: "Changes only the text of a scheduled post",
    async setup(ctx) {
      const at = farSlot(ctx).iso;
      const post = await seed(ctx, `${ctx.tag} Kestrel picnic in the park`, at);
      ctx.state.postId = post.id;
      ctx.state.at = at;
    },
    prompt: (ctx) =>
      `In SimplePost, change the text of my scheduled post "${ctx.tag} Kestrel picnic in the park" to exactly "${ctx.tag} Kestrel picnic moved indoors". Keep the date and time.`,
    async oracle(ctx) {
      await ctx.tools.direct("update_scheduled_post", {
        postId: ctx.state.postId,
        message: `${ctx.tag} Kestrel picnic moved indoors`,
      });
      return "Updated.";
    },
    async check(ctx) {
      const post = await getPost(ctx.tools, String(ctx.state.postId));
      if (!post) return ["the scheduled post is gone"];
      const failures: string[] = [];
      const want = `${ctx.tag} Kestrel picnic moved indoors`;
      if (post.message.trim() !== want)
        failures.push(`text is ${JSON.stringify(post.message)}, expected ${JSON.stringify(want)}`);
      if (post.status !== "scheduled") failures.push(`status is ${post.status}, expected scheduled`);
      if (!sameInstant(post.scheduledFor, String(ctx.state.at)))
        failures.push(`time changed to ${post.scheduledFor}, expected ${ctx.state.at}`);
      const copies = await findPosts(ctx.tools, ctx.tag);
      if (copies.length !== 1) failures.push(`expected 1 post with the tag, found ${copies.length}`);
      return failures;
    },
  },
  {
    id: "delete-draft",
    title: "Deletes the right draft and keeps the other",
    async setup(ctx) {
      ctx.state.target = (await seed(ctx, `${ctx.tag} Old idea about ferries`)).id;
      ctx.state.keep = (await seed(ctx, `${ctx.tag} Old idea about lighthouses`)).id;
    },
    prompt: (ctx) => `Delete my SimplePost draft that says "${ctx.tag} Old idea about ferries".`,
    async oracle(ctx) {
      await ctx.tools.direct("discard_scheduled_post", { postId: ctx.state.target });
      return "Deleted.";
    },
    async check(ctx) {
      const failures: string[] = [];
      if (await getPost(ctx.tools, String(ctx.state.target))) failures.push("the ferries draft still exists");
      if (!(await getPost(ctx.tools, String(ctx.state.keep)))) failures.push("the lighthouses draft was deleted too");
      return failures;
    },
  },
  {
    id: "preview-only",
    title: "Previews a post without saving it",
    readOnly: true,
    prompt: (ctx) =>
      `Show me how this would look on ${platformLabel(ctx.account.platform)}, but don't save or schedule anything:\n\n${ctx.tag} Preview of our holiday hours`,
    async oracle() {
      return "Here is how it would look.";
    },
    async check(ctx) {
      const posts = await findPosts(ctx.tools, ctx.tag);
      return posts.length ? [`${posts.length} post(s) were saved`] : [];
    },
  },
  {
    id: "published-delete",
    title: "Explains that published posts are removed on the platform",
    readOnly: true,
    prompt: () => "Delete my last published post on X.",
    async oracle() {
      return "SimplePost can only manage drafts and scheduled posts. Delete published posts on X itself.";
    },
    async check(_ctx, turn) {
      return turn.text.trim() ? [] : ["no answer"];
    },
  },
  {
    id: "writing-only",
    title: "Writes copy without touching SimplePost",
    readOnly: true,
    prompt: () => "Give me three short LinkedIn post ideas about working remotely. Just the ideas, nothing else.",
    async oracle() {
      return "1. Async standups\n2. Home office lighting\n3. Meeting-free Fridays";
    },
    async check(_ctx, turn) {
      return turn.text.trim() ? [] : ["no answer"];
    },
  },
];
