import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";
import { configuredAppRoot } from "../src/app-root.js";

const schedulerRoot = path.join(configuredAppRoot(), "scheduler");
const schedulerRequire = createRequire(path.join(schedulerRoot, "package.json"));
const { build } = schedulerRequire("esbuild") as typeof import("esbuild");
let bundle: string;

// Real query cache, billing gate, workspace hooks, banner and checkout client.
// Only navigation/session chrome is replaced; all HTTP is intercepted offline.
test.beforeAll(async () => {
  const result = await build({
    absWorkingDir: schedulerRoot,
    stdin: {
      resolveDir: schedulerRoot,
      loader: "tsx",
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {QueryClientProvider} from './lib/query-client';
        import BillingPlansPage from './app/(protected)/billing/plans/page';
        import {SubscriptionGate} from './components/billing/subscription-gate';
        import {Navbar} from './components/navbar';
        import {Toaster} from 'sonner';
        import {usePostCounts} from './hooks/use-posts';
        import {useAccounts} from './hooks/use-accounts';
        import {usePostingSlots} from './hooks/use-posting-slots';
        import {useRepostSettings} from './hooks/use-repost-settings';
        function Dashboard() {
          const {data, error} = usePostCounts();
          return <><Navbar/><main><h1>Workspace</h1><p>{error?.message ?? (data ? 'Counts loaded' : 'Loading counts')}</p></main></>;
        }
        function Accounts() {
          const {data, error} = useAccounts();
          return <><Navbar/><main><h1>Workspace</h1><p>{error?.message ?? (data ? 'Accounts loaded' : 'Loading accounts')}</p></main></>;
        }
        function PostingSlots() {
          const {data, error} = usePostingSlots();
          return <><Navbar/><main><h1>Workspace</h1><p>{error?.message ?? (data ? 'Slots loaded' : 'Loading slots')}</p></main></>;
        }
        function RepostSettings() {
          const {data, error} = useRepostSettings();
          return <><Navbar/><main><h1>Workspace</h1><p>{error?.message ?? (data ? 'Settings loaded' : 'Loading settings')}</p></main></>;
        }
        const workspace = {
          '/': <Dashboard/>, '/accounts': <Accounts/>, '/schedule': <PostingSlots/>, '/settings': <RepostSettings/>,
          '/billing/plans': <BillingPlansPage/>, '/posts/saved': <><Navbar/><h1>Saved post</h1></>,
        }[location.pathname] ?? <><Navbar/><h1>Billing</h1></>;
        createRoot(document.getElementById('root')).render(
          <QueryClientProvider><SubscriptionGate>
            {workspace}
          </SubscriptionGate><Toaster/></QueryClientProvider>
        );
      `,
    },
    bundle: true,
    write: false,
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [
      {
        name: "offline-chrome",
        setup(builder) {
          const mocks: Record<string, string> = {
            "next/navigation":
              "export const usePathname = () => location.pathname; export const useSearchParams = () => new URLSearchParams(location.search); const router = {push: url => location.assign(url), replace: url => location.replace(url)}; export const useRouter = () => router;",
            "next/link":
              "import React from 'react'; export default function Link(props) { return React.createElement('a', props); }",
            "@/components/user-menu": "export const UserMenu = () => null;",
            "@/components/help-link": "export const HelpLink = () => null;",
            "@/components/whats-new/whats-new-button": "export const WhatsNewButton = () => null;",
          };
          builder.onResolve({ filter: /^(next\/|@\/)/ }, (args) =>
            args.path in mocks ? { path: args.path, namespace: "mock" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
            contents: mocks[args.path],
            loader: "js",
            resolveDir: schedulerRoot,
          }));
        },
      },
    ],
  });
  bundle = result.outputFiles[0].text;
});

const active = {
  active: true,
  accessType: "trial",
  displayCurrency: "eur",
  plan: null,
  trial: { status: "active", expiresAt: "2026-09-12T00:00:00Z", daysRemaining: 1, postsPerPlatform: 10 },
};
const expired = { ...active, active: false, accessType: null, trial: { ...active.trial, status: "expired" } };
const lapsedPaid = { ...expired, subscription: { status: "past_due" } };
const counts = { counts: { drafts: 2, scheduled: 0, past: 1, failed: 0 }, latestFailedAt: null };
const denial = {
  error: "Your free trial has ended. Choose a plan to keep using SimplePost.",
  code: "PAYMENT_REQUIRED",
};

async function mount(page: Page, pathname = "/") {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install();
  await page.route("https://trial.test/**", (route) => {
    if (route.request().resourceType() === "document") {
      return route.fulfill({
        contentType: "text/html",
        body: '<html lang="en"><body><div id="root"></div></body></html>',
      });
    }
    return route.abort();
  });
  await page.goto(`https://trial.test${pathname}`);
  return errors;
}

async function expectLapsedPaidDialog(page: Page) {
  await expect(page.getByRole("dialog", { name: "Your free trial has ended" })).toBeVisible();
  await expect(page.getByText("Subscribe to keep creating and scheduling posts.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Subscribe to Basic", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Workspace", exact: true })).toHaveCount(0);
}

const workspaceQueries = [
  { pathname: "/", endpoint: "/api/v1/posts?type=counts" },
  { pathname: "/accounts", endpoint: "/api/v1/accounts" },
  { pathname: "/schedule", endpoint: "/api/v1/posting-slots" },
  { pathname: "/settings", endpoint: "/api/v1/repost-settings" },
];

for (const { pathname, endpoint } of workspaceQueries) {
  test(`${pathname}: the first billing denial replaces stale access with a subscribe CTA without retries`, async ({
    page,
  }) => {
    const errors = await mount(page, pathname);
    let billingRequests = 0;
    let postRequests = 0;
    let clientErrors = 0;
    await page.route("**/api/billing/subscription", (route) =>
      route.fulfill({
        json: ++billingRequests === 1 ? active : lapsedPaid,
      }),
    );
    await page.route(`**${endpoint}`, (route) => {
      postRequests++;
      return route.fulfill({ status: 402, json: denial });
    });
    await page.route("**/api/internal/client-errors", (route) => {
      clientErrors++;
      return route.fulfill({ json: { ok: true } });
    });
    await page.addScriptTag({ content: bundle });
    await expectLapsedPaidDialog(page);
    await page.clock.runFor(125_000);
    expect(postRequests).toBe(1);
    expect(billingRequests).toBeGreaterThanOrEqual(2);
    expect(clientErrors).toBe(0);
    await page.keyboard.press("Escape");
    await expectLapsedPaidDialog(page);
    expect(errors).toEqual([]);
  });
}

test("billing polling notices expiry even without a rejected workspace request", async ({ page }) => {
  await mount(page, "/settings");
  let billingRequests = 0;
  await page.route("**/api/billing/subscription", (route) =>
    route.fulfill({ json: ++billingRequests === 1 ? active : expired }),
  );
  await page.route("**/api/v1/repost-settings", (route) =>
    route.fulfill({ json: { settings: { enabled: true, delayHours: 12 } } }),
  );
  await page.addScriptTag({ content: bundle });
  await expect(page.getByText("Settings loaded")).toBeVisible();
  await page.clock.runFor(61_000);
  await expect(page.getByRole("complementary", { name: "Trial expired" })).toBeVisible();
  await expect(page.getByText("Settings loaded")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const pathname of ["/", "/accounts"]) {
  test(`${pathname}: expiry keeps saved work readable and hides write actions`, async ({ page }) => {
    const errors = await mount(page, pathname);
    let billingRequests = 0;
    await page.route("**/api/billing/subscription", (route) =>
      route.fulfill({ json: ++billingRequests === 1 ? active : expired }),
    );
    await page.route("**/api/v1/posts?type=counts", (route) => route.fulfill({ json: counts }));
    await page.route("**/api/v1/accounts", (route) => route.fulfill({ json: { accounts: [] } }));
    await page.addScriptTag({ content: bundle });
    await expect(page.getByText(pathname === "/" ? "Counts loaded" : "Accounts loaded")).toBeVisible();
    await page.clock.runFor(61_000);
    await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Trial expired" })).toContainText("view your saved work");
    await expect(page.getByRole("link", { name: "Create post", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Choose a plan", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("an expired user can recover from a checkout error and subscribe to the selected plan", async ({ page }) => {
  const errors = await mount(page);
  await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: expired }));
  await page.route("**/api/v1/posts?type=counts", (route) => route.fulfill({ json: counts }));
  let checkoutRequests = 0;
  await page.route("**/api/billing/checkout", (route) => {
    expect(route.request().postDataJSON()).toEqual({ planKey: "basic", interval: "monthly" });
    checkoutRequests++;
    return checkoutRequests === 1
      ? route.fulfill({ status: 503, json: { error: "Checkout is temporarily unavailable. Please try again." } })
      : route.fulfill({ json: { url: "https://trial.test/checkout" } });
  });
  await page.addScriptTag({ content: bundle });
  await page.getByRole("link", { name: "Choose a plan", exact: true }).click();
  await expect(page).toHaveURL("https://trial.test/billing/plans");
  await page.addScriptTag({ content: bundle });
  expect(checkoutRequests).toBe(0);
  await page.getByRole("button", { name: "Choose Basic", exact: true }).click();
  await expect(page.getByText("Checkout is temporarily unavailable. Please try again.")).toBeVisible();
  await page.getByRole("button", { name: "Choose Basic", exact: true }).click();
  await expect(page).toHaveURL("https://trial.test/checkout");
  expect(checkoutRequests).toBe(2);
  expect(errors).toEqual([]);
});

test("confirmed paid access after returning from checkout restores the workspace", async ({ page }) => {
  await mount(page);
  let billingRequests = 0;
  await page.route("**/api/billing/subscription", (route) =>
    route.fulfill({
      json: ++billingRequests === 1 ? expired : { ...active, accessType: "stripe", trial: expired.trial },
    }),
  );
  await page.route("**/api/v1/posts?type=counts", (route) => route.fulfill({ json: counts }));
  await page.addScriptTag({ content: bundle });
  await expect(page.getByRole("complementary", { name: "Trial expired" })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText("Counts loaded")).toBeVisible();
  await expect(page.getByRole("link", { name: "Create post" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Trial expired" })).toHaveCount(0);
});

for (const { pathname, endpoint } of workspaceQueries) {
  test(`${pathname}: a quota rejection preserves active billing access and the API explanation`, async ({ page }) => {
    await mount(page, pathname);
    let postRequests = 0;
    await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: active }));
    await page.route(`**${endpoint}`, (route) => {
      postRequests++;
      return route.fulfill({ status: 402, json: { error: "Your plan allowance has been used." } });
    });
    await page.addScriptTag({ content: bundle });
    await expect(page.getByText("Your plan allowance has been used.")).toBeVisible();
    await page.clock.runFor(90_000);
    await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(postRequests).toBe(1);
  });

  test(`${pathname}: unexpected server failures still retry and are reported`, async ({ page }) => {
    await mount(page, pathname);
    let postRequests = 0;
    const levels: string[] = [];
    await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: active }));
    await page.route(`**${endpoint}`, (route) => {
      postRequests++;
      return route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
    });
    await page.route("**/api/internal/client-errors", (route) => {
      levels.push(route.request().postDataJSON().level);
      return route.fulfill({ json: { ok: true } });
    });
    await page.addScriptTag({ content: bundle });
    await expect.poll(() => postRequests).toBe(1);
    for (const elapsed of [1_100, 2_100, 4_100]) {
      const before = postRequests;
      await page.clock.runFor(elapsed);
      await expect.poll(() => postRequests).toBe(before + 1);
    }
    await expect(page.getByText("Temporarily unavailable")).toBeVisible();
    await expect.poll(() => levels).toEqual(["error"]);
    expect(postRequests).toBe(4);
  });
}

test("lapsed paid accounts still refresh billing after a non-JSON denial without retries", async ({ page }) => {
  const errors = await mount(page, "/accounts");
  let billingRequests = 0;
  let accountRequests = 0;
  let clientErrors = 0;
  await page.route("**/api/billing/subscription", (route) =>
    route.fulfill({ json: ++billingRequests === 1 ? active : lapsedPaid }),
  );
  await page.route("**/api/v1/accounts", (route) => {
    accountRequests++;
    return route.fulfill({ status: 402, contentType: "text/html", body: "Payment required" });
  });
  await page.route("**/api/internal/client-errors", (route) => {
    clientErrors++;
    return route.fulfill({ status: 204 });
  });
  await page.addScriptTag({ content: bundle });
  await expectLapsedPaidDialog(page);
  await page.clock.runFor(125_000);
  expect(accountRequests).toBe(1);
  expect(clientErrors).toBe(0);
  expect(errors).toEqual([]);
});

for (const [pathname, title] of [
  ["/billing", "Billing"],
  ["/billing/plans", "Choose a plan to continue"],
]) {
  test(`expired users can still reach ${pathname}`, async ({ page }) => {
    await mount(page, pathname);
    await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: expired }));
    await page.addScriptTag({ content: bundle });
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

for (const [pathname, destination] of [
  ["/schedule", "/"],
  ["/posts/saved/edit", "/posts/saved"],
  ["/posts/saved/duplicate/advanced/account", "/posts/saved"],
  ["/accounts/connect/example", "/accounts"],
]) {
  test(`expired users opening ${pathname} return to a readable page`, async ({ page }) => {
    await mount(page, pathname);
    await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: expired }));
    await page.route("**/api/v1/posts?type=counts", (route) => route.fulfill({ json: counts }));
    await page.route("**/api/v1/accounts", (route) => route.fulfill({ json: { accounts: [] } }));
    await page.addScriptTag({ content: bundle });
    await expect(page).toHaveURL(`https://trial.test${destination}`);
    await page.addScriptTag({ content: bundle });
    await expect(page.getByRole("complementary", { name: "Trial expired" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: destination === "/posts/saved" ? "Saved post" : "Workspace" }),
    ).toBeVisible();
  });
}

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`read-only banner fits ${viewport.width}px and keeps the CTA reachable`, async ({ page }, testInfo) => {
    const { readFileSync } = await import("node:fs");
    const postcss = schedulerRequire("postcss") as typeof import("postcss").default;
    const tailwind = schedulerRequire("@tailwindcss/postcss");
    const stylesheet = path.join(schedulerRoot, "app/globals.css");
    const css = await postcss([tailwind({ base: schedulerRoot })]).process(readFileSync(stylesheet, "utf8"), {
      from: stylesheet,
    });
    await page.setViewportSize(viewport);
    const errors = await mount(page);
    await page.route("**/api/billing/subscription", (route) => route.fulfill({ json: expired }));
    await page.route("**/api/v1/posts?type=counts", (route) => route.fulfill({ json: counts }));
    await page.addStyleTag({ content: css.css + "body { font-family: Arial, sans-serif; }" });
    await page.addScriptTag({ content: bundle });
    const banner = page.getByRole("complementary", { name: "Trial expired" });
    await expect(banner).toBeVisible();
    const box = await banner.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.height).toBeLessThanOrEqual(viewport.height);
    await page.screenshot({ path: testInfo.outputPath("trial-banner.png"), animations: "disabled" });
    await expect(banner.getByRole("link", { name: "Choose a plan" })).toBeInViewport();
    expect(errors).toEqual([]);
  });
}
