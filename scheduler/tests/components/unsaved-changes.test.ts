/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { buildExistingPostDraft } from "@/components/edit-post-draft";
import { PostDraftProvider, usePostDraft } from "@/components/post-draft-context";
import { ConfirmProvider } from "@/components/ui/confirm";
import { UnsavedPostChanges, useLeaveGuard } from "@/components/unsaved-changes";
import type { SocialPost } from "@/types";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "owner" } } }) }));

const initialDraft = buildExistingPostDraft(
  { message: "Original", media: [], accountIds: ["a"], status: "draft" } as unknown as SocialPost,
  "edit",
);
const cancelled = jest.fn();

function Editor() {
  const draft = usePostDraft();
  const leave = useLeaveGuard();
  return createElement(
    "div",
    null,
    createElement("input", {
      value: draft.message,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => draft.setMessage(event.target.value),
    }),
    createElement("a", { href: "/posts" }, "Posts"),
    createElement("a", { href: "/posts/one/edit/accounts/a" }, "Account version"),
    createElement("button", { onClick: () => leave(cancelled) }, "Cancel edit"),
    createElement("button", { onClick: draft.markSaved }, "Saved"),
  );
}
const edit = (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } });
const unload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(() => {
  jest.clearAllMocks();
  // jsdom cannot navigate; the guard runs earlier, in the capture phase.
  document.addEventListener("click", preventNavigation);
  render(
    createElement(ConfirmProvider, {
      children: createElement(PostDraftProvider, {
        initialDraft,
        children: createElement(UnsavedPostChanges, { path: "/posts/one/edit", children: createElement(Editor) }),
      }),
    }),
  );
});
afterEach(() => {
  cleanup();
  document.removeEventListener("click", preventNavigation);
});
function preventNavigation(event: Event) {
  event.preventDefault();
}

it("lets an unedited, reverted or saved post go without a question", () => {
  expect(unload()).toBe(false);
  edit("Changed");
  expect(unload()).toBe(true);
  edit("Original");
  expect(unload()).toBe(false);
  edit("Changed");
  fireEvent.click(screen.getByText("Saved"));
  fireEvent.click(screen.getByText("Posts"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("asks before a link drops edits and follows it only after a yes", () => {
  edit("Changed");
  fireEvent.click(screen.getByText("Posts"));
  expect(screen.getByRole("alertdialog").textContent).toContain("Leave without saving?");
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(mockPush).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText("Posts"));
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(mockPush).toHaveBeenCalledWith("/posts");
});

it("keeps edits across the per-account pages and guards buttons", () => {
  edit("Changed");
  fireEvent.click(screen.getByText("Account version"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(screen.getByText("Cancel edit"));
  expect(cancelled).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(cancelled).toHaveBeenCalledTimes(1);
});
