import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";
import { configuredAppRoot } from "../src/app-root.js";

const schedulerRoot = path.join(configuredAppRoot(), "scheduler");
const schedulerRequire = createRequire(path.join(schedulerRoot, "package.json"));
const { build } = schedulerRequire("esbuild") as typeof import("esbuild");
let bundle: string;
let styles: string;

// Real Accounts page, handoff component and protected-layout continuation.
// Authentication chrome and HTTP are fixtures; no provider is contacted.
test.beforeAll(async () => {
  const result = await build({
    absWorkingDir: schedulerRoot,
    stdin: {
      resolveDir: schedulerRoot,
      loader: "tsx",
      contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Accounts from './app/(protected)/accounts/page';
      import ProtectedLayout from './app/(protected)/layout';
      import {QueryClientProvider} from './lib/query-client';
      import {UiLocaleProvider} from './lib/i18n/client';
      import arabic from './lib/i18n/messages/ar.json';
      const locale = new URLSearchParams(location.search).get('locale') === 'ar' ? 'ar' : 'en';
      document.documentElement.lang = locale;
      document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
      createRoot(document.getElementById('root')).render(<UiLocaleProvider locale={locale} messages={locale === 'ar' ? arabic : {}}><QueryClientProvider><ProtectedLayout><Accounts/></ProtectedLayout></QueryClientProvider></UiLocaleProvider>);
    `,
    },
    bundle: true,
    write: false,
    // ProtectedLayout can lazy-load the Media editor. Bundle its fonts and
    // illustration in memory so the fixture stays fully offline.
    outdir: "offline",
    loader: { ".woff2": "dataurl", ".webp": "dataurl" },
    format: "iife",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env": "{}",
    },
    plugins: [
      {
        name: "offline-session",
        setup(builder) {
          const mocks: Record<string, string> = {
            "next/navigation": `const params = new URLSearchParams(location.search); export const useSearchParams = () => params; export const usePathname = () => location.pathname; export const useRouter = () => ({replace: (url) => history.replaceState(null, '', url)});`,
            "next/link": "import React from 'react'; export default (props) => React.createElement('a', props);",
            "@/lib/auth/use-login-session":
              "export const useLoginSession = () => ({isPending:false, data: !new URLSearchParams(location.search).has('loggedOut') || sessionStorage.signedIn ? {user: {id: 'test-user'}} : null});",
            "@/lib/auth/auth-client":
              "export {useLoginSession as useSession} from '@/lib/auth/use-login-session'; export const authClient = {signOut: async () => ({})};",
            "@/components/login-form": `import React from 'react'; export const LoginForm = ({callbackURL}) => <button onClick={() => { sessionStorage.signedIn='true'; location.assign(callbackURL); }}>Sign into SimplePost</button>;`,
            "@/components/billing/subscription-gate": "export const SubscriptionGate = ({children}) => children;",
            "@/hooks/use-features":
              "export const useFeatures = () => ({hasFeature: (flag) => flag === 'POST_ANALYTICS' && new URLSearchParams(location.search).has('pilot'), isPending: false});",
            "@/hooks/use-billing":
              "export const useWorkspaceReadOnly = () => false; export const useBillingStatus = () => ({data:{active:true}});",
            "@/components/create-post-webmcp": "export const WebMcpProvider = ({children}) => children;",
            "@/components/schedule-calendar-context":
              "export const ScheduleCalendarProvider = ({children}) => children;",
            "@/components/activation-analytics": "export const ActivationAnalytics = () => null;",
            "@/components/navbar": "export const Navbar = () => null;",
            "@/components/account-avatar": "export const AccountAvatar = () => null;",
            "@/components/help-link": "export const HelpLink = () => null;",
          };
          builder.onResolve({ filter: /^(next\/|@\/)/ }, (args) =>
            args.path in mocks ? { path: args.path, namespace: "mock" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
            contents: mocks[args.path],
            loader: "tsx",
            resolveDir: schedulerRoot,
          }));
        },
      },
    ],
  });
  bundle = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  styles = result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
});

async function install(page: Page, handoffStatus = 200, reconnect = false) {
  await page.route("https://handoff.test/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/bundle.css") return route.fulfill({ contentType: "text/css", body: styles });
    if (url.pathname === "/bundle.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
    if (url.pathname === "/api/v1/publishing-preferences")
      return route.fulfill({ json: { timeZone: "UTC", timeZoneConfirmed: true } });
    if (url.pathname === "/api/v1/accounts") {
      return route.fulfill({
        json: {
          accounts: reconnect ? [{ id: "account-1", platform: "x", username: "fixture", displayName: "Fixture" }] : [],
        },
      });
    }
    if (url.pathname === "/api/connect/handoff") {
      const body = route.request().postDataJSON();
      return route.fulfill({
        status: handoffStatus,
        json:
          handoffStatus === 403
            ? {
                error: "Sign in with the SimplePost account connected to your AI assistant.",
                code: "HANDOFF_ACCOUNT_MISMATCH",
              }
            : {
                connectionType: body.platform === "forem" ? "manual" : "oauth",
                startUrl: `/api/connect/${body.platform}?handoffToken=${body.handoffToken}`,
              },
      });
    }
    if (url.pathname === "/api/connect/x")
      return route.fulfill({ contentType: "text/html", body: "<h1>X authorization</h1>" });
    if (url.pathname === "/provider-consent")
      return route.fulfill({ contentType: "text/html", body: "<h1>X authorization</h1>" });
    if (url.pathname === "/api/connect/forem") return route.fulfill({ json: { success: true } });
    return route.fulfill({
      contentType: "text/html",
      body: '<html data-app-env="prod"><head><link rel="stylesheet" href="/bundle.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
    });
  });
}

test("signed-in users reach provider consent without another Connect click", async ({ page }) => {
  await install(page);
  const prepared = page.waitForRequest("**/api/connect/handoff");
  await page.goto("https://handoff.test/accounts?onboarding=connect&platform=x&handoffToken=fixture");
  expect((await prepared).postDataJSON()).toEqual({ platform: "x", handoffToken: "fixture" });
  await expect(page.getByRole("heading", { name: "X authorization" })).toBeVisible();
});

test("sign-in preserves the selected platform and continues automatically", async ({ page }) => {
  await install(page);
  await page.goto("https://handoff.test/accounts?onboarding=connect&platform=x&handoffToken=fixture&loggedOut=1");
  await page.getByRole("button", { name: "Sign into SimplePost" }).click();
  await expect(page.getByRole("heading", { name: "X authorization" })).toBeVisible();
});

test("manual providers open the existing setup form directly", async ({ page }) => {
  await install(page);
  await page.goto("https://handoff.test/accounts?onboarding=connect&platform=forem&handoffToken=fixture");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("API key");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Continue account setup" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("API key", { exact: true }).fill("offline-fixture-key");
  const saved = page.waitForRequest("**/api/connect/forem");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Connect/ })
    .click();
  expect((await saved).postDataJSON().handoffToken).toBe("fixture");
});

test("a different browser account receives a recovery action without provider navigation", async ({ page }) => {
  await install(page, 403);
  await page.goto("https://handoff.test/accounts?onboarding=connect&platform=x&handoffToken=fixture");
  await expect(page.getByText("Sign in with the SimplePost account connected to your AI assistant.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Use a different SimplePost account" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/accounts");
});

test("AI-origin success stays on confirmation; ordinary connection keeps its previous return", async ({ page }) => {
  await install(page);
  await page.goto("https://handoff.test/accounts?success=true&platform=x&source=assistant_handoff");
  await expect(page.getByText("Account connected. Continue in your AI assistant.")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("say “connected”");
  await page.goto("https://handoff.test/accounts?success=true&platform=x");
  await expect(page.getByText("Account connected. Continue in your AI assistant.")).toHaveCount(0);
});

test("Arabic connection guidance keeps the exact provider and handoff token", async ({ page }) => {
  await install(page, 403);
  const prepared = page.waitForRequest("**/api/connect/handoff");
  await page.goto("https://handoff.test/accounts?onboarding=connect&platform=x&handoffToken=fixture&locale=ar");
  expect((await prepared).postDataJSON()).toEqual({ platform: "x", handoffToken: "fixture" });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByText("سجّل الدخول بحساب SimplePost المرتبط بمساعد الذكاء الاصطناعي لديك.")).toBeVisible();
  await expect(page.getByRole("button", { name: "استخدم حساب SimplePost آخر" })).toBeVisible();
});

async function watchForConnectionDialog(page: Page, title: string) {
  await page.addInitScript((heading) => {
    if (location.pathname !== "/accounts") return;
    const observer = new MutationObserver(() => {
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find(
        (element) => element.querySelector("h2")?.textContent === heading,
      );
      if (!dialog) return;
      sessionStorage.setItem("connection-dialog-seen", "true");
      observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  }, title);
}

test("selecting Threads shows the loading dialog before handing off", async ({ page }) => {
  await install(page);
  await watchForConnectionDialog(page, "Opening Threads");
  await page.route("https://handoff.test/api/connect/threads", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Threads authorization</h1>" }),
  );

  await page.goto("https://handoff.test/accounts");
  const picker = page.getByRole("dialog", { name: "New account" });
  await page.getByRole("button", { name: "Connect account", exact: true }).click();
  await picker.getByRole("button", { name: /^Threads\b/ }).click();
  await expect(page.getByRole("heading", { name: "Threads authorization" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("connection-dialog-seen"))).toBe("true");

  await page.goBack();
  await expect(page.getByRole("dialog", { name: "Opening Threads" })).toBeHidden();
  await page.getByRole("button", { name: "Connect account", exact: true }).click();
  await expect(picker.getByRole("button", { name: /^Threads\b/ })).toBeEnabled();
});

for (const pilot of [false, true]) {
  test(`account recovery uses the correct handoff for pilot access ${pilot}`, async ({ page }) => {
    await install(page, 200, true);
    await watchForConnectionDialog(page, pilot ? "Reconnect X (Twitter)" : "Opening X (Twitter)");
    const authorization = page.waitForRequest("**/api/connect/x*");
    await page.goto(`https://handoff.test/accounts?reconnect=account-1&returnTo=%2Fschedule${pilot ? "&pilot=1" : ""}`);
    const request = await authorization;
    const url = new URL(request.url());
    expect(url.searchParams.get("reconnectAccountId")).toBe(pilot ? "account-1" : null);
    await expect(page.getByRole("heading", { name: "X authorization" })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("connection-dialog-seen"))).toBe("true");
    expect(await page.evaluate(() => sessionStorage.getItem("simplepost:account-connection:return"))).toBe("/schedule");
  });
}
