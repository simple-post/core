/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { act, renderHook, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { buildExistingPostDraft } from "@/components/edit-post-draft";
import { PostDraftProvider, usePostDraft } from "@/components/post-draft-context";
import type { SocialPost } from "@/types";

jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "owner" } } }) }));
const initialDraft = buildExistingPostDraft(
  { message: "Original", media: [], accountIds: ["sent", "failed"], status: "failed" } as unknown as SocialPost,
  "retry",
);
function Editor() {
  const draft = usePostDraft();
  return createElement(
    "div",
    null,
    createElement("input", {
      "aria-label": "Content",
      value: draft.message,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => draft.setMessage(event.target.value),
    }),
    createElement("span", { "data-testid": "version" }, draft.expectedUpdatedAt),
    createElement("span", { "data-testid": "accounts" }, draft.selectedAccountIds.join(",")),
    createElement("button", { onClick: () => draft.saveRecoveryDraft("/posts/saved/edit", ["failed"]) }, "Reconnect"),
    createElement("button", { onClick: draft.clearRecoveryDraft }, "Saved successfully"),
  );
}
function mount() {
  return render(createElement(PostDraftProvider, { initialDraft, children: createElement(Editor) }));
}
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/posts/saved/edit");
});
afterEach(cleanup);

it("keeps the original edit version across a refetch and reconnect", async () => {
  const view = (updatedAt: Date) =>
    createElement(PostDraftProvider, {
      initialDraft: buildExistingPostDraft(
        { message: "Saved", accountIds: [], updatedAt } as unknown as SocialPost,
        "edit",
      ),
      children: createElement(Editor),
    });
  const original = new Date("2030-01-01T10:00:00Z");
  const newer = new Date("2030-01-01T11:00:00Z");
  const editor = render(view(original));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Local edit" } });
  editor.rerender(view(newer));
  expect(screen.getByTestId("version").textContent).toBe(original.toISOString());
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  editor.unmount();
  window.history.replaceState(null, "", "/posts/saved/edit?resumeDraft=1");
  render(view(newer));
  await waitFor(() => expect(screen.getByTestId("version").textContent).toBe(original.toISOString()));
});

it("restores edited content and only failed destinations after a full-page reconnect, once", async () => {
  const editor = mount();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Edited before reconnect" } });
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  editor.unmount();
  window.history.replaceState(null, "", "/posts/saved/edit?resumeDraft=1");
  const restored = mount();
  await waitFor(() => expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Edited before reconnect"));
  expect(screen.getByTestId("accounts").textContent).toBe("failed");
  expect(sessionStorage.length).toBe(0);
  expect(window.location.search).toBe("");
  restored.unmount();
  mount();
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Original");
});

it("does not restore the snapshot into another post's editor", () => {
  const editor = mount();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Private edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  editor.unmount();
  window.history.replaceState(null, "", "/posts/other/edit?resumeDraft=1");
  mount();
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Original");
});

it("does not overwrite an ordinary visit to the same post with an abandoned reconnect snapshot", () => {
  const editor = mount();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Abandoned edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  editor.unmount();
  mount();
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Original");
});

it("discards an abandoned snapshot after a successful save", () => {
  const editor = mount();
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  fireEvent.click(screen.getByRole("button", { name: "Saved successfully" }));
  expect(sessionStorage.length).toBe(0);
  editor.unmount();
  window.history.replaceState(null, "", "/posts/saved/edit?resumeDraft=1");
  mount();
  expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("Original");
});

it("restores the same imported work after connection, retains attribution on edits and drops it on clear", async () => {
  const id = "98765432-1111-4111-8111-111111111111";
  function Composer() {
    const draft = usePostDraft();
    return createElement(
      "div",
      null,
      createElement(
        "button",
        { disabled: !draft.isHydrated, onClick: () => draft.applyPreview(id, "x", "First", ["Second"]) },
        "Import",
      ),
      createElement("button", { onClick: () => draft.setMessage("Edited") }, "Edit"),
      createElement("button", { onClick: draft.resetDraft }, "Clear"),
      createElement(
        "span",
        { "data-testid": "composer" },
        [
          draft.preview?.id,
          draft.message,
          draft.thread[0]?.message,
          draft.selectedAccountIds.join(","),
          draft.postingMode,
        ].join("|"),
      ),
    );
  }
  const open = () => render(createElement(PostDraftProvider, { children: createElement(Composer) }));
  const editor = open();
  fireEvent.click(screen.getByText("Import"));
  fireEvent.click(screen.getByText("Edit"));
  editor.unmount();
  const restored = open();
  await waitFor(() => expect(screen.getByTestId("composer").textContent).toBe(id + "|Edited|Second||draft"));
  fireEvent.click(screen.getByText("Clear"));
  expect(screen.getByTestId("composer").textContent).not.toContain(id);
  restored.unmount();
  open();
  expect(screen.getByTestId("composer").textContent).not.toContain(id);
});

it("restores Reel placement after Story-only edits and isolates customized replies", () => {
  const { result } = renderHook(() => usePostDraft(), {
    wrapper: ({ children }) => createElement(PostDraftProvider, { initialDraft, children }),
  });
  act(() => result.current.setAccountOptions({ ig: { shareToFeed: false } }));
  act(() => result.current.setAccountOptions({ ig: { ...result.current.accountOptions.ig, placement: "story" } }));
  expect(result.current.accountOptions.ig).toEqual({ placement: "story" });
  act(() => result.current.setAccountOptions({ ig: { placement: "story", locationId: "123" } }));
  act(() => result.current.setAccountOptions({ ig: { locationId: "123" } }));
  expect(result.current.accountOptions.ig).toEqual({ shareToFeed: false, locationId: "123" });
  const custom = { enabled: true, message: "custom", media: [] };
  const existing = [{ message: "Existing" }];
  act(() =>
    result.current.setAccountOverrides({
      a: custom,
      b: { ...custom, thread: existing },
      c: { ...custom, enabled: false },
    }),
  );
  act(() => result.current.setSplitReplies([{ message: "New" }]));
  expect(result.current.thread).toEqual([{ message: "New" }]);
  expect(result.current.accountOverrides.a.thread).toEqual([]);
  expect(result.current.accountOverrides.b.thread).toEqual(existing);
  expect(result.current.accountOverrides.c.thread).toBeUndefined();
});
