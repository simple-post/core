import { chromium, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { guardRestRequest, PRODUCTION_HOSTS, SmokeSafetyError } from "./guards.js";
import type { SmokeUi } from "./runner.js";

type Options = {
  origin: string;
  storageStatePath: string;
  artifactsDir: string;
  now: () => number;
  headless?: boolean;
  /** Record a Playwright trace (kept on failure). Traces contain the session cookie: local use only. */
  trace?: boolean;
  timeoutMs?: number;
};

async function poll(read: () => Promise<boolean>, timeoutMs: number, message: () => Promise<string> | string) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await read().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(await message());
}

/**
 * The signed-in web app, driven with the saved session. A context-wide route
 * guard aborts every post write except the single draft edit under test, so a
 * changed composer default can never publish or schedule from here.
 */
export function smokeBrowser(options: Options): SmokeUi & { close(failed: boolean): Promise<void> } {
  const timeout = options.timeoutMs ?? 30_000;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let editing: { id: string; to: string; reject: (error: Error) => void } | undefined;
  const violations: string[] = [];

  const guard = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (PRODUCTION_HOSTS.includes(url.hostname)) {
      violations.push(`blocked production request ${url.hostname}`);
      return route.abort("blockedbyclient");
    }
    const method = request.method().toUpperCase();
    if (
      url.origin !== options.origin ||
      !url.pathname.startsWith("/api/v1/posts") ||
      ["GET", "HEAD", "OPTIONS"].includes(method)
    )
      return route.continue();
    try {
      const body = request.postDataJSON() as Record<string, unknown> | null;
      const target = `/api/v1/posts/${encodeURIComponent(editing?.id ?? "")}`;
      if (!editing || method !== "PATCH" || url.pathname !== target)
        throw new SmokeSafetyError(`web UI attempted ${method} ${url.pathname}; only the draft edit is allowed`);
      guardRestRequest(method, url.pathname, body, options.now(), {
        posts: new Set([editing.id]),
        categories: new Set(),
      });
      if (body?.postingMode !== "draft")
        throw new SmokeSafetyError(`web edit submitted postingMode ${JSON.stringify(body?.postingMode)}, not draft`);
      if (body.message !== editing.to) throw new SmokeSafetyError("web edit submitted an unexpected message");
    } catch (error) {
      violations.push((error as Error).message);
      editing?.reject(error as Error);
      return route.abort("blockedbyclient");
    }
    return route.continue();
  };

  const ensure = async () => {
    if (context) return context;
    await mkdir(options.artifactsDir, { recursive: true });
    browser = await chromium.launch({ headless: options.headless ?? true });
    context = await browser.newContext({
      storageState: options.storageStatePath,
      locale: "en-US",
      timezoneId: "UTC",
      viewport: { width: 1440, height: 1000 },
    });
    context.setDefaultTimeout(timeout);
    if (options.trace) await context.tracing.start({ screenshots: true, snapshots: true });
    await context.route("**/*", guard);
    return context;
  };

  const withPage = async (name: string, fn: (page: Page) => Promise<void>) => {
    const page = await (await ensure()).newPage();
    try {
      await fn(page);
    } catch (error) {
      await page
        .screenshot({ path: path.join(options.artifactsDir, `ui-${name}.png`), fullPage: true })
        .catch(() => {});
      throw error;
    } finally {
      await page.close().catch(() => {});
    }
  };

  return {
    async assertDraftListed(postId, text) {
      await withPage("drafts-list", async (page) => {
        await page.goto(`${options.origin}/?tab=drafts`);
        // Each card links to the post; drafts are ordered by last update, newest first.
        const card = page.locator(`a[href=${JSON.stringify(`/posts/${postId}`)}]`).filter({ hasText: text });
        await card.first().waitFor({ state: "visible" });
      });
    },
    async editDraftMessage(postId, from, to) {
      await withPage("draft-edit", async (page) => {
        await page.goto(`${options.origin}/posts/${encodeURIComponent(postId)}/edit`);
        const message = page.getByLabel("Message", { exact: true });
        await poll(
          async () => (await message.inputValue()) === from,
          timeout,
          async () =>
            `web composer did not load the draft text (saw ${JSON.stringify(await message.inputValue().catch(() => null))})`,
        );
        await message.fill(to);
        await page.locator("#post-draft").click();
        const blocked = new Promise<never>((_, reject) => {
          editing = { id: postId, to, reject };
        });
        void blocked.catch(() => {});
        try {
          const response = page.waitForResponse(
            (r) => new URL(r.url()).pathname === `/api/v1/posts/${postId}` && r.request().method() === "PATCH",
            { timeout: timeout * 2 },
          );
          await page.locator('button[type="submit"]').click();
          const result = await Promise.race([response, blocked]);
          if (!result.ok())
            throw new Error(`web draft save failed (${result.status()}): ${(await result.text()).slice(0, 300)}`);
        } finally {
          editing = undefined;
        }
      });
      if (violations.length) throw new SmokeSafetyError(violations.join("; "));
    },
    async close(failed) {
      if (context && options.trace)
        await context.tracing
          .stop(failed || violations.length ? { path: path.join(options.artifactsDir, "ui-trace.zip") } : undefined)
          .catch(() => {});
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    },
  };
}
