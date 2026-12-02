import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { OAuthConsent } from "@/app/oauth/authorize/oauth-consent";
import { UiLocaleProvider } from "@/lib/i18n/client";
import germanCopy from "@/lib/i18n/copy/de.json";

jest.mock("next/navigation", () => ({
  useSearchParams: () =>
    new URLSearchParams({ client_id: "client", redirect_uri: "https://example.com", state: "s", code_challenge: "c" }),
}));
jest.mock("@/lib/auth/use-login-session", () => ({
  useLoginSession: () => ({ data: { user: { name: "Reviewer", email: "review@example.com" } }, isPending: false }),
}));
jest.mock("@/lib/analytics/browser-events", () => ({ trackBrowserFunnelEvent: jest.fn() }));
jest.mock("@/components/login-form", () => ({ LoginForm: () => null }));
jest.mock("@/components/ui/button", () => ({
  Button: ({ children }: { children: React.ReactNode }) => createElement("button", null, children),
}));

const review = {
  clientId: "client",
  name: "Field Notes",
  provider: null,
  redirectUri: "https://example.com",
  destination: "https://example.com",
  requestedScope: null,
  scopes: ["accounts:read", "posts:read", "posts:validate", "posts:write"],
};

it("preselects read/write and offers read-only for Muse", () => {
  const html = renderToStaticMarkup(createElement(OAuthConsent, { review, allowReadOnly: true }));
  const inputs = html.match(/<input[^>]*>/g) ?? [];
  expect(inputs).toHaveLength(2);
  expect(inputs.find((input) => input.includes('value="read_write"'))).toContain('checked=""');
  expect(inputs.find((input) => input.includes('value="read_only"'))).not.toContain('checked=""');
  expect(html).toContain("Choose access");
});

it("identifies an unverified app and its registered destination", () => {
  const html = renderToStaticMarkup(createElement(OAuthConsent, { review, allowReadOnly: false }));
  expect(html).not.toContain('name="access_mode"');
  expect(html).not.toContain("Choose access");
  expect(html).toContain("Field Notes");
  expect(html).toContain("Unverified app name");
  expect(html).toContain("https://example.com");
  expect(html).toContain(
    "Publishing now creates public content on the selected platforms. Review the tool-call details before approving.",
  );
});

it("keeps the existing consent localized for other clients", () => {
  const html = renderToStaticMarkup(
    createElement(UiLocaleProvider, {
      locale: "de",
      messages: germanCopy,
      children: createElement(OAuthConsent, { review, allowReadOnly: false }),
    }),
  );
  expect(html).toContain(germanCopy["Unverified app name"]);
  expect(html).toContain(germanCopy["Validate drafts and import media"]);
  expect(html).not.toContain('name="access_mode"');
});

it("limits the summary to the granted scopes", () => {
  const html = renderToStaticMarkup(
    createElement(OAuthConsent, {
      review: { ...review, scopes: ["email", "posts:read"] },
      allowReadOnly: false,
    }),
  );
  expect(html).toContain("See your email address");
  expect(html).toContain("Inspect post history");
  expect(html).not.toContain("publish posts");
  expect(html).not.toContain("Publishing now");
  expect(html).not.toContain("View connected social accounts");
});

it("names the callback provider without giving the requesting app Muse privileges", () => {
  const html = renderToStaticMarkup(
    createElement(OAuthConsent, {
      review: { ...review, provider: "Claude" },
      allowReadOnly: false,
    }),
  );
  expect(html).toContain("Connect through Claude?");
  expect(html).not.toContain("Unverified app name");
  expect(html).not.toContain("Field Notes");
  expect(html).not.toContain("Choose access");
});
