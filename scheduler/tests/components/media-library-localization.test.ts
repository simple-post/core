/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";

import { Settings } from "@/components/media-library/controls";
import { ReplyText } from "@/components/media-library/reply-text";
import { UiLocaleProvider } from "@/lib/i18n/client";

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

it("translates Media settings and shows storage in locale-formatted human units", () => {
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch;
  const data = {
    consent: true,
    storageBytes: 1_572_864,
    storageMiB: 102_400,
    ai: { configured: true, monthlyRemaining: 5, monthlyLimit: 20 },
  } as Parameters<typeof Settings>[0]["data"];
  const size = (value: number, unit: string) =>
    new Intl.NumberFormat("de", { style: "unit", unit, maximumFractionDigits: 1 }).format(value);
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(UiLocaleProvider, {
        locale: "de",
        messages: {
          "Media settings": "Medieneinstellungen",
          "{{used}} of {{limit}} used · {{perFile}} per file": "{{used}} von {{limit}} belegt · {{perFile}} pro Datei",
        },
        children: createElement(Settings, { data, close: jest.fn(), refresh: jest.fn() }),
      }),
    ),
  );
  expect(screen.getByRole("heading", { name: "Medieneinstellungen" })).toBeTruthy();
  expect(
    screen.getByText(
      `${size(1.5, "megabyte")} von ${size(100, "gigabyte")} belegt · ${size(100, "megabyte")} pro Datei`.replaceAll(
        /\s+/g,
        " ",
      ),
    ),
  ).toBeTruthy();
});

it("renders bold text and lists in assistant replies without interpreting HTML", () => {
  const text = "Two **cave** photos:\n- **First** one\n- <img src=x>\n1. Then\nStill **streaming";
  const { container } = render(createElement("div", null, createElement(ReplyText, { text })));
  expect([...container.querySelectorAll("strong")].map((node) => node.textContent)).toEqual(["cave", "First"]);
  expect([...container.querySelectorAll("ul li")].map((node) => node.textContent)).toEqual([
    "First one",
    "<img src=x>",
  ]);
  expect(container.querySelectorAll("ol li")).toHaveLength(1);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("Still **streaming");
});
