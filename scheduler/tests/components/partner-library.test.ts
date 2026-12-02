/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { PartnerLibrary } from "@/components/partner-library";

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});
it("keeps a failed file selected and appends each successful file once, in selection order", async () => {
  const copied = jest.fn(),
    close = jest.fn(),
    requests: string[] = [];
  const medias = ["A", "B"].map((assetId) => ({
    itemId: assetId,
    assetId,
    name: assetId,
    mediaType: "image",
    sectionId: "one",
    sectionTitle: "First day",
    thumbnailUrl: null,
  }));
  const fetchMock = jest.fn(async (url: string, options?: RequestInit) => {
    let body: unknown;
    let ok = true;
    if (options?.method === "POST") {
      const { id } = JSON.parse(String(options.body));
      requests.push(id);
      ok = requests.join(",") !== "B,A";
      body = ok ? { filename: id, type: "image", url: "https://example.test/" + id } : { error: "Copy interrupted" };
    } else {
      body = url.includes("kind=galleries")
        ? { galleries: [{ id: "one", name: "Weekend" }] }
        : { items: medias, nextOffset: null };
    }
    return { ok, json: async () => body } as Response;
  });
  const original = global.fetch;
  global.fetch = fetchMock as typeof fetch;
  try {
    render(
      createElement(QueryClientProvider, {
        client: new QueryClient(),
        children: createElement(PartnerLibrary, {
          userId: "pilot",
          remaining: 3,
          add: copied,
          close,
          setImporting: () => {},
        }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Weekend" }));
    fireEvent.click(await screen.findByRole("button", { name: "B" }));
    fireEvent.click(screen.getByRole("button", { name: "A" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 to post" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Copy interrupted");
    expect(copied.mock.calls[0][0].map((file: { filename: string }) => file.filename)).toEqual(["B"]);
    fireEvent.click(screen.getByRole("button", { name: "Add 1 to post" }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(requests).toEqual(["B", "A", "A"]);
    expect(copied.mock.calls[1][0].map((file: { filename: string }) => file.filename)).toEqual(["A"]);
  } finally {
    global.fetch = original;
  }
});
