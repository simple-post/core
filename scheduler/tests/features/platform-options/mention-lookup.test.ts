/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });

import { createElement, useState } from "react";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { PeopleTags } from "@/features/platform-options/people-tags";
import type { ConnectedAccount } from "@/types";

const originalFetch = global.fetch;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock;
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

function respond(candidates: { id: string; name: string; username?: string }[]) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ candidates }) });
}

function composer(platform: string, extra: Partial<ConnectedAccount> = {}, initial: Record<string, unknown> = {}) {
  const update = jest.fn();
  const account = { id: "destination", platform, ...extra } as ConnectedAccount;
  function Composer() {
    const [options, setOptions] = useState(initial);
    return createElement(PeopleTags, {
      account,
      accounts: [],
      workspaceId: "team",
      options,
      media: [{ id: "media", type: "image", size: 12, filename: "image.jpg", url: "https://example.com/image.jpg" }],
      update: (key, value) => {
        update(key, value);
        setOptions((previous) => ({ ...previous, [key]: value }));
      },
    });
  }
  render(createElement(Composer));
  return update;
}

it("only bills X when requested, stores the resolved ID once, and requires a choice for name searches", async () => {
  const update = composer("twitter");
  const field = screen.getByLabelText("X handle or name");
  fireEvent.change(field, { target: { value: "@ash" } });
  expect(fetchMock).not.toHaveBeenCalled();
  respond([{ id: "11", name: "Ashley", username: "ash" }]);
  fireEvent.click(screen.getByRole("button", { name: "Add by handle" }));
  await screen.findByText("@ash");
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/v1/accounts/destination/mention-candidates",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ query: "@ash", mode: "exact", workspaceId: "team" }),
    }),
  );
  expect(update).toHaveBeenLastCalledWith("taggedUserIds", ["11"]);
  fireEvent.change(field, { target: { value: "Ashley Jones" } });
  respond([
    { id: "22", name: "Ashley Jones", username: "jones" },
    { id: "33", name: "Ashley Jones", username: "other" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Search by name" }));
  const choice = await screen.findByRole("button", { name: /Ashley Jones @jones/ });
  expect(update).toHaveBeenCalledTimes(1);
  fireEvent.click(choice);
  expect(update).toHaveBeenLastCalledWith("taggedUserIds", ["11", "22"]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("ignores an earlier paid lookup if the user edits its handle before it finishes", async () => {
  const update = composer("x");
  let finish!: (response: unknown) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const input = screen.getByLabelText("X handle or name");
  fireEvent.change(input, { target: { value: "@first" } });
  fireEvent.click(screen.getByRole("button", { name: "Add by handle" }));
  fireEvent.change(input, { target: { value: "@different" } });
  await act(async () =>
    finish({ ok: true, json: async () => ({ candidates: [{ id: "11", name: "First", username: "first" }] }) }),
  );
  expect(update).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("keeps an Instagram personal username when optional business discovery returns no profile", async () => {
  const update = composer("instagram", { canLookupInstagramHandles: true }, { collaborators: [""] });
  fireEvent.change(screen.getByLabelText("Instagram collaborator username"), { target: { value: "@personal" } });
  expect(update).toHaveBeenLastCalledWith("collaborators", ["personal"]);
  expect(fetchMock).not.toHaveBeenCalled();
  respond([]);
  fireEvent.click(screen.getByRole("button", { name: "Check professional account" }));
  await screen.findByText("No professional profile found. You can still use this username.");
  expect(update).toHaveBeenCalledTimes(1);
});

it("keeps Instagram media tag input available on connections without lookup", () => {
  const update = composer("instagram", {}, { instagramTags: [{ username: "", mediaIndex: 0, x: 0.5, y: 0.5 }] });
  fireEvent.change(screen.getByLabelText("Public Instagram username"), { target: { value: "@person" } });
  expect(update).toHaveBeenLastCalledWith("instagramTags", [expect.objectContaining({ username: "person" })]);
  expect(screen.queryByRole("button", { name: "Check professional account" })).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("adds a LinkedIn profile URL result without guessing the person's display name", async () => {
  const update = composer("linkedin", { canSearchMentionFollowers: true });
  respond([{ id: "urn:li:person:123", name: "", username: "ash-j" }]);
  fireEvent.change(screen.getByLabelText("Follower name or LinkedIn profile URL"), {
    target: { value: "linkedin.com/in/ash-j" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search followers" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith("linkedinMentions", [{ urn: "urn:li:person:123", name: "" }]),
  );
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).mode).toBe("exact");
  fireEvent.change(screen.getByLabelText("Exact name in post text"), { target: { value: "Ashley Jones" } });
  expect(update).toHaveBeenLastCalledWith("linkedinMentions", [{ urn: "urn:li:person:123", name: "Ashley Jones" }]);
});

it("keeps Facebook Page search separate from photo tags", async () => {
  const update = composer("facebook", { canSearchFacebookPages: true });
  respond([{ id: "77", name: "Example Page" }]);
  fireEvent.change(screen.getByLabelText("Facebook Page name"), { target: { value: "Example" } });
  fireEvent.click(screen.getByRole("button", { name: "Search Pages" }));
  fireEvent.click(await screen.findByRole("button", { name: /Example Page/ }));
  expect(update).toHaveBeenLastCalledWith("facebookMentions", [{ pageId: "77", name: "Example Page" }]);
});
