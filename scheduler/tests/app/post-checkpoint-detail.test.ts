/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, type ReactNode } from "react";

import { act, cleanup, render, screen } from "@testing-library/react";

import EditPostLayout from "@/app/(protected)/posts/[id]/edit/layout";
import PostDetailPage from "@/app/(protected)/posts/[id]/page";

const mockReplace = jest.fn();
const warning = "Check the account and reconcile its result before retrying this post.";
const mockPost = {
  id: "post",
  status: "failed",
  createdAt: new Date(),
  accountIds: [],
  message: "Hello",
  media: [],
  needsReconciliation: true,
  errorMessage: warning,
  errorDetails: { failedPlatforms: [{ platform: "instagram", message: warning }] },
  accountResults: { ig: { platform: "instagram", success: false, error: "PUBLISH_OUTCOME_UNKNOWN" } },
};
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock("@/hooks/use-posts", () => ({ usePost: () => ({ data: mockPost }) }));
jest.mock("@/hooks/use-workspace-scope", () => ({ useWorkspaceScope: () => ({ id: null }) }));
jest.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ hasFeature: () => false }) }));
jest.mock("@/hooks/use-post-series", () => ({ usePostSeries: () => null, useDeletePostSeries: () => ({}) }));
jest.mock("@/hooks/use-billing", () => ({ useWorkspaceReadOnly: () => false }));
jest.mock("@/hooks/use-move-to-draft", () => ({ useMoveToDraft: () => null }));
jest.mock("@/hooks/use-mutations", () => ({ useDeletePost: () => ({}), useSubmitPost: () => ({}) }));
jest.mock("@/hooks/use-accounts", () => ({ useAccounts: () => ({ data: [] }) }));
jest.mock("@/components/navbar", () => ({ Navbar: () => null }));
jest.mock("@/components/analytics/post-analytics-panel", () => ({}));
jest.mock("@/components/schedule-post-dialog", () => ({}));
jest.mock("@/components/post-note", () => ({ PostNote: () => null }));
jest.mock("@/components/share-post", () => ({ SharePost: () => null }));
jest.mock("@/components/tiktok-recovery-notice", () => ({ TikTokRecoveryNotice: () => null }));
jest.mock("@/components/feedback/publish-failed-report", () => ({ PublishFailedReport: () => null }));
jest.mock("@/components/visual/post-actions", () => ({ DeletePostAction: () => null }));
jest.mock("@/components/workspaces/team-screen", () => ({}));
jest.mock("@/components/workspaces/use-team-workspace", () => ({}));
jest.mock("@/components/workspaces/composer-draft", () => ({}));
jest.mock("@/components/unsaved-changes", () => ({
  UnsavedPostChanges: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/components/post-draft-context", () => ({
  PostDraftProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/components/scheduling/composer-schedule", () => ({
  ComposerScheduleProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/features/platform-preview", () => ({ PlatformPostPreview: () => null, PublishedPostLinks: () => null }));

beforeEach(() => {
  mockPost.needsReconciliation = true;
  mockReplace.mockClear();
});
afterEach(cleanup);

it("preserves the provider warning and suppresses retry until the live checkpoint is reconciled", async () => {
  const params = Promise.resolve({ id: "post" });
  const page = () => createElement(PostDetailPage, { params });
  const view = await act(async () => render(page()));
  expect(screen.getAllByText("Check status").length).toBeGreaterThan(0);
  expect(screen.getByText(warning)).toBeTruthy();
  expect(screen.queryByText("Post failed")).toBeNull();
  expect(screen.queryByText("Edit and Retry")).toBeNull();
  expect(screen.queryByText("Fix and retry this post safely")).toBeNull();
  mockPost.needsReconciliation = false;
  view.rerender(page());
  expect(screen.getByText("Post failed")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Edit and Retry" }).getAttribute("href")).toBe("/posts/post/edit");
});

it("redirects direct edit and customization visits until resolved", async () => {
  const params = Promise.resolve({ id: "post" });
  const edit = () => createElement(EditPostLayout, { params, children: "Edit form" });
  const view = await act(async () => render(edit()));
  expect(mockReplace).toHaveBeenCalledWith("/posts/post");
  expect(screen.queryByText("Edit form")).toBeNull();
  mockPost.needsReconciliation = false;
  view.rerender(edit());
  expect(screen.getByText("Edit form")).toBeTruthy();
});
