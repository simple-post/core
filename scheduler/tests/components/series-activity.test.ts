/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, render, screen } from "@testing-library/react";

import { Activity } from "@/components/media-library/series-parts";
import { UiLocaleProvider } from "@/lib/i18n/client";
import german from "@/lib/i18n/copy/de.json";
import type { PlanSummary } from "@/lib/media-series/plan";

afterEach(cleanup);

function activity(action: PlanSummary["action"], count: number, pending: number) {
  const slot = "2026-12-27T08:00:00.000Z";
  const series: PlanSummary = {
    id: "series",
    name: "Winter",
    action,
    count,
    pending: Array.from({ length: pending }, () => ({ slot })),
    status: pending ? "active" : "done",
    nextAt: slot,
    repeat: false,
    workspaceId: null,
    error: null,
    lastSlot: null,
  };
  return createElement(Activity, { series: [series], busy: false, update: jest.fn() });
}

it.each([
  [0, 0, "0 drafts created"],
  [1, 0, "1 draft created"],
  [2, 0, "2 drafts created"],
  [0, 1, "0 of 1 draft created"],
  [1, 1, "1 of 2 drafts created"],
] as const)("uses the series total for draft agreement with %i complete and %i pending", (count, pending, label) => {
  render(activity("draft", count, pending));
  expect(screen.getByText(label)).toBeTruthy();
});

it("uses the active locale for draft counts", () => {
  render(createElement(UiLocaleProvider, { locale: "de", messages: german, children: activity("draft", 1, 0) }));
  expect(screen.getByText("1 Entwurf erstellt")).toBeTruthy();
});

it("keeps approval and schedule outcomes distinct from draft creation", () => {
  const view = render(activity("review", 1, 1));
  expect(screen.getByText("1 of 2 sent for approval")).toBeTruthy();
  view.rerender(activity("schedule", 1, 0));
  expect(screen.getByText("1 scheduled")).toBeTruthy();
});
