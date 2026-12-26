/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, type ComponentProps } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

import { CreatePostForm } from "@/components/create-post-form";
import { PostForm } from "@/components/post-form";
import type { PostLinksModal } from "@/components/post-links-modal";
import { ComposerScheduleProvider } from "@/components/scheduling/composer-schedule";
import { TooltipProvider } from "@/components/ui/tooltip";
import { preferredPostAccountIds, rememberPostAccountIds } from "@/lib/posting/account-selection";
import { ApiResponseError } from "@/lib/utils/api-response-error";
import type { SocialPost } from "@/types";

const mockPush = jest.fn();
const mockSubmit = jest.fn();
const mockClear = jest.fn();
const mockReset = jest.fn();
const mockSelect = jest.fn();
const mockDefaults = jest.fn();
const mockValidation = {
  summary: { isValid: true, errors: [], warnings: [], errorCount: 0, warningCount: 0 },
  results: [],
  accounts: [],
};
let mockModal: ComponentProps<typeof PostLinksModal>;
const fixtureAccounts = ["sent", "failed"].map((id) => ({ id, platform: "linkedin", username: id }));
let mockAccounts = fixtureAccounts;
const mockDraft = {
  message: "My post",
  media: [],
  selectedAccountIds: ["sent", "failed"],
  postingMode: "now",
  scheduledDate: "",
  scheduledTime: "",
  accountOptions: {},
  accountOverrides: {},
  repostSettings: { enabled: false, delayHours: 12 },
  firstComment: { enabled: false, text: "", delayMinutes: 0 },
  thread: [],
  quotePostId: null,
  hasDraftContent: true,
  isHydrated: true,
  storageError: null,
  setMessage: jest.fn(),
  setMedia: jest.fn(),
  setSelectedAccountIds: mockSelect,
  applyDefaultAccountIds: mockDefaults,
  setPostingMode: jest.fn(),
  setScheduledDate: jest.fn(),
  setScheduledTime: jest.fn(),
  setAccountOptions: jest.fn(),
  setAccountOverrideMedia: jest.fn(),
  setAccountOverrideThread: jest.fn(),
  setThread: jest.fn(),
  setQuotePostId: jest.fn(),
  setRepostSettings: jest.fn(),
  setFirstComment: jest.fn(),
  addThreadSegment: jest.fn(),
  removeThreadSegment: jest.fn(),
  updateThreadSegmentMessage: jest.fn(),
  updateThreadSegmentMedia: jest.fn(),
  resetDraft: mockReset,
  saveRecoveryDraft: jest.fn().mockReturnValue(true),
  clearRecoveryDraft: mockClear,
};
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "composer-user" } } }) }));
jest.mock("@/hooks/use-accounts", () => ({ useAccounts: () => ({ data: mockAccounts, isLoading: false }) }));
jest.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ hasFeature: () => false }) }));
jest.mock("@/hooks/use-posts", () => ({ usePost: () => ({ data: undefined }) }));
jest.mock("@/hooks/use-repost-settings", () => ({ useRepostSettings: () => ({ data: undefined }) }));
jest.mock("@/hooks/use-mutations", () => ({ useSubmitPost: () => ({ mutateAsync: mockSubmit, isPending: false }) }));
jest.mock("@/components/post-draft-context", () => ({ usePostDraft: () => mockDraft }));
jest.mock("@/lib/validation/post-validation", () => ({ validatePostForResolvedAccounts: () => mockValidation }));
jest.mock("@/features/platform-preview", () => ({ PlatformPostPreview: () => null }));
jest.mock("@/components/billing/trial-post-allowance", () => ({
  useTrialPostAllowance: () => ({ blocked: false, maxThreadSegments: 20 }),
  TrialLimitNotice: () => null,
  TrialExpiryScheduleWarningNotice: () => null,
}));
jest.mock("@/components/account-selector", () => ({ AccountSelector: () => null }));
jest.mock("@/components/post-content-editor", () => ({ PostContentEditor: () => null }));
jest.mock("@/components/schedule-picker", () => ({ SchedulePicker: () => null }));
jest.mock("@/components/tiktok-settings", () => ({ TikTokSettings: () => null }));
jest.mock("@/components/post-links-modal", () => ({
  PostLinksModal: (props: ComponentProps<typeof PostLinksModal>) => {
    mockModal = props;
    return null;
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockAccounts = fixtureAccounts;
  window.localStorage.clear();
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.fetch = jest.fn(
    async (url) =>
      ({
        ok: true,
        json: async () =>
          url === "/api/v1/publishing-preferences"
            ? { defaultAccountIds: [], hasSavedDestinations: false }
            : mockValidation,
      }) as Response,
  );
  mockSubmit.mockResolvedValue({
    post: { id: "saved-post", status: "failed" },
    postingResults: [
      { accountId: "sent", platform: "linkedin", success: true },
      { accountId: "failed", platform: "linkedin", success: false, error: "Publish failed" },
    ],
  });
});
afterEach(cleanup);

function mountForm(element: React.ReactElement) {
  return render(
    createElement(QueryClientProvider, {
      client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      children: createElement(TooltipProvider, {
        children: createElement(ComposerScheduleProvider, { children: element }),
      }),
    }),
  );
}

it("offers the sole account as the new-post destination", () => {
  mockAccounts = [fixtureAccounts[1]];
  mountForm(createElement(CreatePostForm));
  expect(mockDefaults).toHaveBeenCalledWith(["failed"]);
});

it("restores connected destinations from browser storage until a shared preference is saved", async () => {
  rememberPostAccountIds(["sent", "disconnected"], "composer-user");
  rememberPostAccountIds(["failed"], "other-user");
  rememberPostAccountIds(["failed"], "composer-user", "another-workspace");
  mountForm(createElement(CreatePostForm));
  await waitFor(() => expect(mockDefaults).toHaveBeenCalledWith(["sent"]));
});

it("uses the cross-app destination preference in place of a prior browser selection", async () => {
  rememberPostAccountIds(["sent"], "composer-user");
  const defaultFetch = jest.mocked(fetch).getMockImplementation()!;
  jest.mocked(fetch).mockImplementation((url, options) =>
    url === "/api/v1/publishing-preferences"
      ? Promise.resolve({
          ok: true,
          json: async () => ({ defaultAccountIds: ["failed", "disconnected"], hasSavedDestinations: true }),
        } as Response)
      : defaultFetch(url, options),
  );
  mountForm(createElement(CreatePostForm));
  await waitFor(() => expect(mockDefaults).toHaveBeenCalledWith(["failed"]));
});

it.each(["create", "duplicate"])(
  "%s clears or leaves the composer and recovers through the saved post after a partial failure",
  async (mode) => {
    const existingPost = {
      id: "original",
      status: "published",
      message: "Original",
      media: [],
      accountIds: ["sent", "failed"],
    } as unknown as SocialPost;
    const view =
      mode === "create"
        ? mountForm(createElement(CreatePostForm))
        : mountForm(createElement(PostForm, { mode: "duplicate", existingPost }));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(mockModal.postId).toBe("saved-post"));
    expect(mockModal.onEditFailed).toBeUndefined();
    expect(mockClear).toHaveBeenCalled();
    expect(mockReset).toHaveBeenCalled();
    act(() => mockModal.onOpenChange(false));
    expect(mockPush).toHaveBeenCalledWith("/posts/saved-post");
  },
);

it.each(["create", "duplicate"])(
  "%s retains request uncertainty even after every platform reported success",
  async (mode) => {
    mockSubmit.mockImplementationOnce(async ({ onPostingResult }) => {
      for (const accountId of ["sent", "failed"]) onPostingResult({ accountId, platform: "linkedin", success: true });
      throw new Error("Final response lost after platform acceptance");
    });
    const existingPost = {
      id: "original",
      status: "published",
      message: "Original",
      media: [],
      accountIds: ["sent", "failed"],
    } as unknown as SocialPost;
    const view =
      mode === "create"
        ? mountForm(createElement(CreatePostForm))
        : mountForm(createElement(PostForm, { mode: "duplicate", existingPost }));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(mockModal.outcomeUncertain).toBe(true));
    expect(mockModal.results.every((result) => result.success)).toBe(true);
    expect(mockModal.postId).toBeUndefined();
  },
);

it.each(["draft", "schedule", "now"])("clears the last reply and custom version on %s edits", async (postingMode) => {
  const existingPost = {
    id: "saved-post",
    status: "draft",
    message: "My post",
    accountIds: ["sent", "failed"],
    media: [],
    thread: [{ message: "Removed reply" }],
    accountOverrides: { sent: { message: "Disabled custom version" } },
    accountOptions: { sent: { visibility: "CONNECTIONS" } },
  } as unknown as SocialPost;
  mockAccounts = fixtureAccounts.map((account) => ({ ...account, platform: "threads" }));
  const prior = { ...mockDraft };
  try {
    Object.assign(mockDraft, { postingMode, scheduledDate: "2099-01-08", scheduledTime: "14:00" });
    const view = mountForm(createElement(PostForm, { mode: "edit", existingPost }));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
    const submitted = mockSubmit.mock.calls[0][0];
    expect(submitted).toMatchObject({ mode: "edit", postId: existingPost.id });
    expect(submitted.body).toMatchObject({ postingMode, thread: [] });
    expect(submitted.body.accountOverrides).toEqual({});
    expect(submitted.body.accountOptions).toEqual({});
  } finally {
    Object.assign(mockDraft, prior);
  }
});

it.each(["clear", "replace"])("can %s only the failed destination's custom content on retry", async (action) => {
  const saved = {
    sent: { message: "Already sent", media: [{ type: "image", url: "https://example.com/sent.jpg" }] },
    pending: { message: "Still scheduled", thread: [{ message: "Scheduled reply" }] },
  };
  const existingPost = {
    id: "saved-post",
    status: "failed",
    message: "My post",
    accountIds: ["sent", "pending", "failed"],
    media: [],
    accountOverrides: { ...saved, failed: { message: "Failed version" } },
    accountOptions: { sent: { visibility: "PUBLIC" }, failed: { visibility: "CONNECTIONS" } },
  } as unknown as SocialPost;
  const replacement = { message: "Updated version", media: [] };
  const prior = { ...mockDraft };
  try {
    Object.assign(mockDraft, {
      selectedAccountIds: ["failed"],
      accountOverrides: { failed: { ...replacement, enabled: action === "replace" } },
      accountOptions: action === "replace" ? { failed: { visibility: "PUBLIC" } } : {},
    });
    const view = mountForm(createElement(PostForm, { mode: "retry", existingPost }));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
    const { body } = mockSubmit.mock.calls[0][0];
    expect(body.accountIds).toEqual(["failed"]);
    expect(body.accountOverrides).toEqual(action === "replace" ? { ...saved, failed: replacement } : saved);
    // Retry options are merged by account on the server. Only overwrite the selected destination.
    expect(body.accountOptions).toEqual({ failed: action === "replace" ? { visibility: "PUBLIC" } : {} });
  } finally {
    Object.assign(mockDraft, prior);
  }
});

it("keeps an existing failed post's retry in its editor and selects only the failed account", async () => {
  const existingPost = {
    id: "saved-post",
    status: "failed",
    message: "Original",
    media: [],
    accountIds: ["sent", "failed"],
  } as unknown as SocialPost;
  const view = mountForm(createElement(PostForm, { mode: "retry", existingPost }));
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(mockSubmit).toHaveBeenCalled());
  expect(mockModal.onEditFailed).toBe(mockSelect);
  mockModal.onEditFailed?.(["failed"]);
  expect(mockSelect).toHaveBeenCalledWith(["failed"]);
});

it("shows a rejected retry once without marking the individual destinations as failed", async () => {
  const error = "This post has no durable publishing record.";
  mockSubmit.mockRejectedValueOnce(new ApiResponseError({ error }, "Retry failed", 400));
  const existingPost = {
    id: "saved-post",
    status: "failed",
    message: "Original",
    media: [],
    accountIds: ["sent", "failed"],
  } as unknown as SocialPost;
  const view = mountForm(createElement(PostForm, { mode: "retry", existingPost }));
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(mockModal.requestError).toBe(error));
  expect(mockModal.open).toBe(true);
  expect(mockModal.results).toEqual([]);
  expect(mockModal.outcomeUncertain).toBe(false);
});

it.each(["create", "duplicate"])(
  "%s drops an earlier saved-post ID when a new attempt loses its response",
  async (mode) => {
    const existingPost = {
      id: "original",
      status: "published",
      message: "Original",
      media: [],
      accountIds: ["sent", "failed"],
    } as unknown as SocialPost;
    const view =
      mode === "create"
        ? mountForm(createElement(CreatePostForm))
        : mountForm(createElement(PostForm, { mode: "duplicate", existingPost }));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(mockModal.postId).toBe("saved-post"));
    mockSubmit.mockRejectedValueOnce(new TypeError("Connection lost"));
    fireEvent.submit(view.container.querySelector("form")!);
    await waitFor(() => expect(mockModal.results[0]?.uncertain).toBe(true));
    expect(mockModal.postId).toBeUndefined();
  },
);

it("clears both browser and shared destination preferences on explicit Clear all", async () => {
  rememberPostAccountIds(["sent", "failed"], "composer-user");
  const view = mountForm(createElement(CreatePostForm));
  await waitFor(() => expect(mockDefaults).toHaveBeenCalled());
  const confirm = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(view.getByRole("button", { name: "Clear all" }));
  expect(preferredPostAccountIds(fixtureAccounts, "composer-user")).not.toEqual([]);
  fireEvent.click(view.getByRole("button", { name: "Clear all" }));
  confirm.mockRestore();
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/publishing-preferences",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ defaultAccountIds: [] }) }),
    ),
  );
  expect(preferredPostAccountIds(fixtureAccounts, "composer-user")).toEqual([]);
});
