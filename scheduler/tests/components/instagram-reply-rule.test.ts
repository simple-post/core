/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import { ReplyRule } from "@/components/meta-engagement";

it("rechecks an armed rule on Inbox refresh even after closing the dialog", async () => {
  const original = global.fetch;
  const fetcher = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ rule: null }) });
  global.fetch = fetcher;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const key = ["ig-reply-rule", "studio", "profile", "post"];
  client.setQueryData(key, { rule: { keyword: "menu", body: "Today's colors" } });
  try {
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ReplyRule, {
          scope: { accountId: "profile", workspaceId: "studio" },
          postId: "post",
          itemId: "item",
        }),
      ),
    );
    expect(screen.getByText("Active")).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
    const refresh = async () => {
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["ig-reply-rule", "studio"] });
      });
    };
    await refresh();
    await waitFor(() => expect(screen.queryByText("Active")).toBeNull());
    await refresh();
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    client.clear();
    global.fetch = original;
  }
});
