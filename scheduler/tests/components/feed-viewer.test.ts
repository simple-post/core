/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { FeedViewer } from "@/components/feed/feed-viewer";

jest.mock("@simple-post/preview-react", () => ({
  PostPreview: ({ data }: { data: { message: string; replyTo?: { message: string }[] } }) =>
    jest
      .requireActual<typeof import("react")>("react")
      .createElement(
        "div",
        { "data-testid": "preview" },
        [data.replyTo?.[0]?.message, data.message].filter(Boolean).join(" > "),
      ),
}));
jest.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));

function item(id: string, seen: boolean, extra: Record<string, unknown> = {}) {
  return {
    id,
    platform: "x",
    nativeUrl: `https://x.com/a/status/${id}`,
    publishedAt: "2026-12-01T10:00:00.000Z",
    content: { author: { username: "someone" }, text: `Post ${id}` },
    seen,
    actions: { like: true, reply: true },
    like: { liked: false, status: null, error: null },
    reply: null,
    ...extra,
  };
}

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it("starts at the oldest unread post, marks posts seen when moving on, and moves back through history", async () => {
  const requests: string[] = [];
  let unread = 2;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${url}${init?.body ? ` ${String(init.body)}` : ""}`);
    let body: unknown;
    if (url === "/api/feed")
      body = {
        unreadCount: 2,
        history: [item("h1", true)],
        unread: [
          item("u1", false, {
            content: {
              author: { username: "a" },
              text: "Reply",
              replyTo: [{ author: { username: "p" }, text: "Parent" }],
            },
          }),
          item("u2", false),
        ],
        hasMore: false,
        accounts: [{ id: "acct", platform: "x", username: "me", displayName: null }],
      };
    else if (url.endsWith("/seen")) body = { unreadCount: --unread };
    else if (url.endsWith("/like")) body = { ...item("u2", false), like: { liked: true, status: "sent", error: null } };
    return { ok: true, json: async () => body } as Response;
  }) as typeof fetch;

  render(createElement(QueryClientProvider, { client: new QueryClient(), children: createElement(FeedViewer) }));
  await waitFor(() => expect(screen.getByTestId("preview").textContent).toBe("Parent > Reply"));
  expect(screen.getByRole("status").textContent).toBe("Unread: 2");

  fireEvent.click(screen.getByRole("button", { name: "Next post" }));
  expect(screen.getByTestId("preview").textContent).toBe("Post u2");
  await waitFor(() => expect(requests).toContain("POST /api/feed/items/u1/seen"));
  expect(screen.getByRole("status").textContent).toBe("Unread: 1");

  fireEvent.click(screen.getByRole("button", { name: "Like" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Liked" })).toBeTruthy());
  expect(requests).toContain('POST /api/feed/items/u2/like {"accountId":"acct"}');

  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
  });
  expect(screen.getByTestId("preview").textContent).toBe("Parent > Reply");
  fireEvent.click(screen.getByRole("button", { name: "Previous post" }));
  expect(screen.getByTestId("preview").textContent).toBe("Post h1");
  expect(screen.getByRole("button", { name: "Previous post" })).toHaveProperty("disabled", true);

  // Moving forward over already seen posts does not mark them again.
  fireEvent.click(screen.getByRole("button", { name: "Next post" }));
  fireEvent.click(screen.getByRole("button", { name: "Next post" }));
  fireEvent.click(screen.getByRole("button", { name: "Next post" }));
  await waitFor(() => expect(screen.getByText("You're all caught up.")).toBeTruthy());
  expect(requests.filter((request) => request.endsWith("/seen"))).toEqual([
    "POST /api/feed/items/u1/seen",
    "POST /api/feed/items/u2/seen",
  ]);
  expect(screen.getByRole("status").textContent).toBe("Unread: 0");
});
