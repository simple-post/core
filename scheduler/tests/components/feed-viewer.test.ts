/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";
import type * as React from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { FeedViewer } from "@/components/feed/feed-viewer";

jest.mock("@simple-post/preview-react", () => ({
  PostPreview: ({ data }: { data: { message: string; replyTo?: { message: string }[] } }) =>
    jest
      .requireActual<typeof React>("react")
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
        accounts: [{ id: "acct", platform: "x", username: "me", displayName: null, canLike: true }],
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

function pageFor(post = item("u1", false), canLike = true) {
  return {
    unreadCount: 1,
    history: [],
    unread: [post],
    hasMore: false,
    accounts: [{ id: "acct", platform: "x", username: "me", displayName: null, canLike }],
  };
}

function response(data: unknown, ok = true) {
  return { ok, json: async () => data } as Response;
}

async function mountViewer(readOnly = false) {
  render(
    createElement(QueryClientProvider, {
      client: new QueryClient(),
      children: createElement(FeedViewer, { readOnly }),
    }),
  );
  await screen.findByTestId("preview");
}

it("restores unread progress from the server if saving fails", async () => {
  const request = jest.fn(async (url: string) => (url.endsWith("/seen") ? response({}, false) : response(pageFor())));
  global.fetch = request as typeof fetch;
  await mountViewer();
  fireEvent.click(screen.getByRole("button", { name: "Next post" }));
  await waitFor(() => expect(screen.getByTestId("preview").textContent).toBe("Post u1"));
  expect(screen.getByRole("status").textContent).toBe("Unread: 1");
  expect(request).toHaveBeenCalledTimes(3);
});

it("offers retry instead of a caught-up message on pagination failure", async () => {
  let attempts = 0;
  global.fetch = jest.fn(async (url: string) => {
    if (url.endsWith("/seen")) return response({ unreadCount: 1 });
    if (url.includes("after=")) return ++attempts === 1 ? response({}, false) : response(pageFor(item("u2", false)));
    return response({ ...pageFor(), hasMore: true, unreadCount: 2 });
  }) as typeof fetch;
  await mountViewer();
  fireEvent.click(screen.getByRole("button", { name: "Next post" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText("Post u2");
  expect(attempts).toBe(2);
});

it.each(["read-only", "missing-scope", "uncertain", "pending", "sent"])(
  "blocks unavailable actions by button and keyboard (%s)",
  async (mode) => {
    const replyStatus = ["uncertain", "pending", "sent"].includes(mode) ? mode : null;
    const post = item("u", false, { reply: replyStatus ? { status: replyStatus, body: "Previous reply" } : null });
    const request = jest.fn(async () => response(pageFor(post, mode !== "missing-scope")));
    global.fetch = request as typeof fetch;
    await mountViewer(mode === "read-only");
    if (mode === "uncertain") expect(screen.getByText("Check the platform to confirm your reply.")).toBeTruthy();
    if (mode !== "missing-scope") {
      expect(screen.getByRole("button", { name: mode === "sent" ? "Replied" : "Reply" })).toHaveProperty(
        "disabled",
        true,
      );
      fireEvent.keyDown(window, { key: "c" });
      expect(screen.queryByRole("textbox")).toBeNull();
    }
    if (mode === "read-only" || mode === "missing-scope") {
      expect(screen.getByRole("button", { name: "Like" })).toHaveProperty("disabled", true);
      fireEvent.keyDown(window, { key: "l" });
    }
    expect(request).toHaveBeenCalledTimes(1);
  },
);

describe("mobile Feed", () => {
  const matchMedia = window.matchMedia;
  const observer = globalThis.ResizeObserver;
  beforeEach(() => {
    window.matchMedia = jest
      .fn()
      .mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    jest.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(1200);
    jest.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    jest.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1200);
    global.fetch = jest.fn(async (url: string) =>
      response(
        url.endsWith("/seen")
          ? { unreadCount: 1 }
          : { ...pageFor(), unreadCount: 2, unread: [item("a", false), item("b", false)] },
      ),
    ) as typeof fetch;
  });
  afterEach(() => {
    window.matchMedia = matchMedia;
    globalThis.ResizeObserver = observer;
  });

  function swipe(target: Element, dy: number, dx = 0) {
    fireEvent.touchStart(target, { touches: [{ clientX: 80, clientY: 300 }] });
    fireEvent.touchEnd(target, { touches: [], changedTouches: [{ clientX: 80 + dx, clientY: 300 + dy }] });
  }

  it("pages past overflowing posts, with a separate scrolling mode that never marks the post seen", async () => {
    await mountViewer();
    const preview = screen.getByTestId("preview");
    fireEvent.click(await screen.findByRole("button", { name: "Read more" }));
    swipe(preview, -180);
    swipe(preview, 180);
    const exit = screen.getByRole("button", { name: "Done" });
    expect(exit.querySelector("svg")).not.toBeNull();
    swipe(exit, -180);
    swipe(screen.getByRole("main"), -180);
    fireEvent.wheel(preview, { deltaY: 400 });
    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByRole("button", { name: "Next post" })).toHaveProperty("disabled", true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    swipe(preview, -180);
    await screen.findByText("Post b");
    expect(global.fetch).toHaveBeenCalledWith("/api/feed/items/a/seen", expect.objectContaining({ method: "POST" }));
    swipe(screen.getByRole("main"), 180);
    await screen.findByText("Post a");
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("ignores horizontal, short, cancelled and multi-touch gestures and keeps reply drafts", async () => {
    await mountViewer();
    const post = screen.getByTestId("preview");
    swipe(post, -90, 200);
    swipe(post, -30);
    fireEvent.touchStart(post, { touches: [{ clientX: 0, clientY: 200 }] });
    fireEvent.touchCancel(post);
    fireEvent.touchEnd(post, { touches: [], changedTouches: [{ clientX: 0, clientY: 10 }] });
    fireEvent.touchStart(post, {
      touches: [
        { clientX: 0, clientY: 200 },
        { clientX: 10, clientY: 150 },
      ],
    });
    fireEvent.touchEnd(post, { touches: [], changedTouches: [{ clientX: 0, clientY: 10 }] });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Draft" } });
    swipe(post, -200);
    expect(screen.getByRole("textbox")).toHaveProperty("value", "Draft");
    expect(screen.getByTestId("preview").textContent).toBe("Post a");
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
