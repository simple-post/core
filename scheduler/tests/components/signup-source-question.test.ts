/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });

import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { SignupSourceQuestion } from "@/components/onboarding/signup-source-question";

jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "owner" } } }) }));

const LABEL = "How did you hear about SimplePost? (optional)";
const fetchMock = jest.fn();
const originalFetch = globalThis.fetch;
function respond({ ask = true, saved = true } = {}) {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === "PUT" ? { ok: saved, json: async () => ({ saved }) } : { ok: true, json: async () => ({ ask }) },
  );
}
function show() {
  return render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(SignupSourceQuestion)));
}
const answers = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(init.body));

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as never;
});
afterEach(cleanup);
afterAll(() => {
  globalThis.fetch = originalFetch;
});

it("adds no button that could compete with the setup steps", async () => {
  respond();
  show();
  await screen.findByLabelText(LABEL);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("option", { name: "Skip question" })).toBeTruthy();
});

it("offers the AI assistant option and saves the chosen answer", async () => {
  respond();
  show();
  const select = await screen.findByLabelText(LABEL);
  expect(screen.getByRole("option", { name: "AI assistant (ChatGPT, Claude, Perplexity…)" })).toBeTruthy();
  fireEvent.change(select, { target: { value: "ai_assistant" } });
  expect(document.activeElement).toBe(await screen.findByText("Thanks — that helps."));
  expect(answers()).toEqual([{ source: "ai_assistant" }]);
  expect(screen.queryByLabelText(LABEL)).toBeNull();
});

it("disappears when skipped", async () => {
  respond();
  show();
  fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: "skipped" } });
  await waitFor(() => expect(screen.queryByLabelText(LABEL)).toBeNull());
  await waitFor(() => expect(answers()).toEqual([{ source: "skipped" }]));
  expect(screen.getByRole("status").textContent).toBe("");
});

it("is hidden until the account is known to be asked", async () => {
  respond();
  show();
  expect(screen.getByLabelText(LABEL).parentElement?.className).toContain("invisible");
  await waitFor(() => expect(screen.getByLabelText(LABEL).parentElement?.className).not.toContain("invisible"));
});

it("stays hidden once answered", async () => {
  respond({ ask: false });
  show();
  await waitFor(() => expect(screen.queryByLabelText(LABEL)).toBeNull());
});

it("says that setup can continue when the answer is not saved", async () => {
  respond({ saved: false });
  show();
  fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: "search" } });
  expect(await screen.findByText("Could not save your answer. You can continue without it.")).toBeTruthy();
});
