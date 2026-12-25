/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, type ReactElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PostDraftProvider } from "@/components/post-draft-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { workspaceDraftFromPost } from "@/components/workspaces/composer-draft";
import { PostDetail } from "@/components/workspaces/detail";
import { TeamPosts } from "@/components/workspaces/team-posts";
import type { Item, Workspace } from "@/components/workspaces/types";
import { WorkspacePostForm } from "@/components/workspaces/workspace-post-form";
import type { WorkspaceCommand } from "@/lib/workspaces/contracts";

const mockUseAccounts = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/lib/auth/auth-client", () => ({ useSession: () => ({ data: { user: { id: "member" } } }) }));
jest.mock("@/hooks/use-accounts", () => ({
  useAccounts: (workspaceId?: string | null) => mockUseAccounts(workspaceId),
}));
let mockBigBang = false;
const mockNextSlots = jest.fn();
jest.mock("@/hooks/use-features", () => ({
  useFeatures: () => ({ hasFeature: (feature: string) => mockBigBang && feature === "BIGBANG" }),
}));
jest.mock("@/hooks/use-scheduling", () => ({
  useCategories: (workspaceId: string) => ({
    data: workspaceId === "ws1" ? [{ id: "news", name: "Team news", color: "blue", position: 0 }] : [],
  }),
  useNextSlots: (params: unknown) => mockNextSlots(params),
}));
jest.mock("@/features/platform-preview", () => ({ PlatformPostPreview: () => null }));
jest.mock("@/components/post-content-editor", () => ({
  PostContentEditor: ({ message, onMessageChange }: { message: string; onMessageChange: (value: string) => void }) =>
    createElement("textarea", {
      "aria-label": "Message",
      value: message,
      onChange: (event: { target: { value: string } }) => onMessageChange(event.target.value),
    }),
}));

const accounts = [
  { id: "li1", platform: "linkedin", platformAccountId: "pli1", displayName: "Company", username: "company" },
  { id: "x1", platform: "x", platformAccountId: "px1", displayName: "Brand", username: "brand" },
];
const post: Item = {
  id: "post1",
  title: "Launch",
  plannedAt: "2030-01-02T10:00:00.000Z",
  quotePostId: null,
  repost: null,
  variants: ["li1", "x1"].map((accountId) => {
    const account = accounts.find((item) => item.id === accountId)!;
    return {
      platform: account.platform as "linkedin" | "x",
      caption: "Hello team",
      accountId,
      destination: { label: account.displayName, platformAccountId: account.platformAccountId },
      fileIds: [],
      options: {},
    };
  }),
  ownerId: "member",
  dueAt: null,
  stateId: "draft",
  revision: 3,
  currentReviewId: null,
  deliveredAt: null,
  reviews: [],
  events: [],
};
const workspace: Workspace = {
  id: "ws1",
  name: "Team",
  icon: "T",
  color: "blue" as Workspace["color"],
  description: "",
  creatorId: "owner",
  member: { userId: "member", role: "Editor", approver: false },
  states: [],
  members: [{ userId: "member", role: "Editor", approver: false, user: { name: "Member", email: "m@example.com" } }],
  posts: [post],
  files: [],
  accounts,
  invites: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockBigBang = false;
  window.localStorage.clear();
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  mockUseAccounts.mockReturnValue({ data: accounts, isLoading: false });
});
afterEach(cleanup);

function mount(element: ReactElement) {
  return render(
    createElement(QueryClientProvider, {
      client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      children: createElement(TooltipProvider, {
        children: createElement(PostDraftProvider, {
          workspaceId: workspace.id,
          initialDraft: workspaceDraftFromPost(workspace.id, workspace.files, post),
          children: element,
        }),
      }),
    }),
  );
}

function editForm(run: (cmd: WorkspaceCommand) => Promise<boolean>) {
  return createElement(WorkspacePostForm, { workspace, post, busy: false, run, close: jest.fn() });
}

it("saves the workspace category and selected shared slot for review", async () => {
  mockBigBang = true;
  const at = new Date(2031, 3, 7, 9, 30);
  mockNextSlots.mockReturnValue({
    data: { platforms: ["linkedin", "x"].map((platform) => ({ platform, scheduledFor: at.toISOString() })) },
  });
  const run = jest.fn(async () => true);
  const { container } = mount(editForm(run));
  fireEvent.click(screen.getByRole("radio", { name: "Team news" }));
  expect(mockNextSlots).toHaveBeenLastCalledWith(
    expect.objectContaining({ workspaceId: "ws1", categoryId: "news", sharedTime: true, accountIds: ["li1", "x1"] }),
  );
  expect(screen.queryByText("Different time per platform")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Schedule for next slot/ }));
  await act(async () => {
    fireEvent.submit(container.querySelector("form")!);
  });
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ categoryId: "news", plannedAt: at.toISOString(), intent: "review" }),
  );
});

it("uses the Personal destinations with per-account settings for workspace accounts", () => {
  mount(editForm(jest.fn()));

  expect(mockUseAccounts).toHaveBeenCalledWith("ws1");
  expect(screen.getByRole("button", { name: "LinkedIn: Company" }).getAttribute("aria-pressed")).toBe("true");
  const settings = screen.getByRole("link", { name: "Settings for LinkedIn: Company" });
  expect(settings.getAttribute("href")).toBe("/posts/post1/edit/advanced/li1?workspace=ws1");
});

it("shows the Threads link limit before scheduling, without blocking drafts", () => {
  const threads = {
    id: "th1",
    platform: "threads",
    platformAccountId: "pth1",
    displayName: "Nature",
    username: "nature",
  };
  const team = { ...workspace, accounts: [...accounts, threads], member: { ...workspace.member, approver: true } };
  mockUseAccounts.mockReturnValue({ data: team.accounts, isLoading: false });
  const run = jest.fn(async () => true);
  const { container } = mount(
    createElement(WorkspacePostForm, { workspace: team, post, busy: false, run, close: jest.fn() }),
  );
  const urls = Array.from({ length: 6 }, (_, index) => `https://example.com/${index}`);
  const message = screen.getByLabelText("Message");
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  fireEvent.change(message, { target: { value: urls.join(" ") } });
  expect(submit.disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Threads: .*nature/i }));
  expect(screen.getByText(/Threads allows up to 5 unique links per post. This post has 6/)).toBeTruthy();
  expect(submit.disabled).toBe(true);
  fireEvent.submit(container.querySelector("form")!);
  expect(run).not.toHaveBeenCalled();

  fireEvent.change(message, { target: { value: urls.slice(0, 5).join(" ") } });
  expect(screen.queryByText(/Threads allows up to 5 unique links/)).toBeNull();
  expect(submit.disabled).toBe(false);
  fireEvent.change(message, { target: { value: urls.join(" ") } });
  fireEvent.click(screen.getByRole("radio", { name: "Save as Draft" }));
  expect(submit.disabled).toBe(false);
});

it("saves an unchanged edit with the saved variants so the approval stays valid", async () => {
  const run = jest.fn(async () => true);
  const { container } = mount(editForm(run));

  await act(async () => {
    fireEvent.submit(container.querySelector("form")!);
  });

  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "edit",
      postId: "post1",
      revision: 3,
      intent: "review",
      plannedAt: post.plannedAt,
    }),
  );
  const [command] = run.mock.calls[0] as unknown as [Extract<WorkspaceCommand, { action: "edit" }>];
  command.variants.forEach((variant, index) => expect(variant).toBe(post.variants[index]));
});

it("applies the shared message to every account that does not customize it", async () => {
  const run = jest.fn(async () => true);
  const { container } = mount(editForm(run));

  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Updated for everyone" } });
  await act(async () => {
    fireEvent.submit(container.querySelector("form")!);
  });

  const [command] = run.mock.calls[0] as unknown as [Extract<WorkspaceCommand, { action: "edit" }>];
  expect(command.variants.map((variant) => [variant.accountId, variant.caption])).toEqual([
    ["li1", "Updated for everyone"],
    ["x1", "Updated for everyone"],
  ]);
});

it("offers Instagram's Paid Partnership label on a workspace Reel and keeps it when saving", async () => {
  const instagram = {
    id: "ig1",
    platform: "instagram",
    platformAccountId: "pig1",
    displayName: "Brand IG",
    username: "brandig",
    instagramViaFacebook: true,
  };
  mockUseAccounts.mockReturnValue({ data: [...accounts, instagram], isLoading: false });
  const reel: Item = {
    ...post,
    variants: [
      {
        platform: "instagram",
        caption: "Reel",
        accountId: "ig1",
        destination: { label: "Brand IG", platformAccountId: "pig1" },
        fileIds: ["vid"],
        options: { paidPartnership: true },
      },
    ],
  };
  const files = [{ id: "vid", filename: "reel.mp4", mime: "video/mp4", size: 10 }];
  const run = jest.fn(async () => true);
  const { container } = render(
    createElement(QueryClientProvider, {
      client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      children: createElement(TooltipProvider, {
        children: createElement(PostDraftProvider, {
          workspaceId: workspace.id,
          initialDraft: workspaceDraftFromPost(workspace.id, files, reel),
          children: createElement(WorkspacePostForm, {
            workspace: { ...workspace, files, posts: [reel] },
            post: reel,
            busy: false,
            run,
            close: jest.fn(),
          }),
        }),
      }),
    }),
  );

  expect(screen.getByRole("checkbox", { name: /Paid Partnership/ }).getAttribute("aria-checked")).toBe("true");
  await act(async () => {
    fireEvent.submit(container.querySelector("form")!);
  });
  const [command] = run.mock.calls[0] as unknown as [Extract<WorkspaceCommand, { action: "edit" }>];
  expect(command.variants[0].options).toEqual({ paidPartnership: true });
});

it("can remove a planned time and save without a title field", async () => {
  const run = jest.fn(async () => true);
  const { container } = mount(editForm(run));
  expect(screen.queryByLabelText(/Post title/)).toBeNull();
  expect(screen.getByRole("radio", { name: "Post Now" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Submit for review" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Save as Draft" }));
  await act(async () => {
    fireEvent.submit(container.querySelector("form")!);
  });
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: "edit", plannedAt: null }));
});

it("offers immediate approval to an approver without a separate scheduling action", () => {
  const run = jest.fn(async () => true);
  const team = {
    ...workspace,
    member: { ...workspace.member, approver: true },
    states: [{ kind: "draft", id: "draft", name: "Draft", position: 0 }],
  };
  mount(createElement(PostDetail, { workspace: team, post, run, edit: jest.fn() }));
  expect(screen.queryByText("Start work")).toBeNull();
  expect(screen.getByRole("button", { name: "Delete post" })).toBeTruthy();
  const confirm = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  confirm.mockRestore();
  expect(run).toHaveBeenCalledWith({ action: "approve", postId: post.id, revision: post.revision });
  expect(screen.queryByRole("button", { name: "Schedule post" })).toBeNull();
});
it("schedules an untimed approval without editing its content", () => {
  const run = jest.fn(async () => true);
  const team = { ...workspace, states: [{ kind: "approved", id: "approved", name: "Approved", position: 3 }] };
  const snapshot = { ...post, plannedAt: null };
  const approved = {
    ...snapshot,
    stateId: "approved",
    currentReviewId: "rev",
    reviews: [
      {
        id: "rev",
        snapshot,
        requestedAt: "2030-01-02T10:00:00Z",
        requestedBy: "member",
        outcome: "approved",
        decidedBy: "member",
        deliveries: [],
      },
    ],
  };
  mount(createElement(PostDetail, { workspace: team, post: approved, run, edit: jest.fn() }));
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  expect(screen.getByRole("dialog", { name: "Schedule approved post" })).toBeTruthy();
  expect(run).not.toHaveBeenCalled();
});

it("keeps the review count highlighted even on the review tab until the queue clears", () => {
  const team = {
    ...workspace,
    states: [{ kind: "review", id: "review", name: "In review", position: 1 }],
    posts: [{ ...post, stateId: "review" }],
  };
  const renderTab = (w: Workspace) =>
    createElement(TeamPosts, { workspace: w, selectedTab: "approvals", setTab: jest.fn() });
  const { rerender } = mount(renderTab(team));
  expect(screen.getByRole("tab", { name: /Needs Review/ }).querySelector(".bg-destructive")?.textContent).toBe("1");
  rerender(renderTab({ ...team, posts: [] }));
  expect(screen.getByRole("tab", { name: /Needs Review/ }).querySelector(".bg-destructive")).toBeNull();
});

it("lets approvers publish immediately without sending the previous planned time", async () => {
  const run = jest.fn(async () => true);
  const team = { ...workspace, member: { ...workspace.member, approver: true } };
  const { container } = mount(
    createElement(WorkspacePostForm, { workspace: team, post, busy: false, run, close: jest.fn() }),
  );
  fireEvent.click(screen.getByRole("radio", { name: "Post Now" }));
  await act(async () => {
    fireEvent.submit(container.querySelector("form")!);
  });
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: "edit", intent: "now", plannedAt: null }));
});

it("lets an approver edit scheduled content or move it back to draft without granting deletion", async () => {
  const team = {
    ...workspace,
    member: { ...workspace.member, role: "Viewer", approver: true },
    states: [
      { kind: "approved", id: "approved", name: "Approved", position: 2 },
      { kind: "draft", id: "draft", name: "Draft", position: 0 },
    ],
  };
  const scheduled: Item = {
    ...post,
    deliveredAt: "2026-01-01T10:00:00Z",
    stateId: "approved",
    currentReviewId: "rev",
    reviews: [
      {
        id: "rev",
        snapshot: post,
        requestedAt: "2026-01-01T10:00:00Z",
        requestedBy: "editor",
        outcome: "approved",
        decidedBy: "other",
        deliveries: [{ id: "delivery", status: "scheduled", accounts: [] }],
      },
    ],
  };
  const run = jest.fn(async () => true);
  const detail = mount(createElement(PostDetail, { workspace: team, post: scheduled, run, edit: jest.fn() }));
  expect(screen.getByRole("button", { name: "Edit post" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete post" })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Move back to draft" }));
  });
  expect(run).toHaveBeenCalledWith({
    action: "move",
    postId: scheduled.id,
    revision: scheduled.revision,
    stateId: "draft",
  });
  detail.unmount();
  mount(createElement(WorkspacePostForm, { workspace: team, post: scheduled, busy: false, run, close: jest.fn() }));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Edited scheduled post" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "edit",
      intent: "schedule",
      variants: expect.arrayContaining([expect.objectContaining({ caption: "Edited scheduled post" })]),
    }),
  );
});

it("replaces a hydrated selection with the calendar scope and permits later edits", () => {
  mockBigBang = true;
  mockNextSlots.mockReturnValue({ data: undefined });
  mount(
    createElement(WorkspacePostForm, {
      workspace,
      busy: false,
      run: jest.fn(),
      close: jest.fn(),
      plannedDay: new Date(2031, 3, 7, 9, 30),
      slot: { category: "news", accountIds: ["x1"], platforms: [] },
    }),
  );
  expect(mockNextSlots).toHaveBeenLastCalledWith(expect.objectContaining({ accountIds: ["x1"], categoryId: "news" }));
  const linkedin = screen.getByRole("button", { name: "LinkedIn: Company" });
  expect(linkedin.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(linkedin);
  expect(linkedin.getAttribute("aria-pressed")).toBe("true");
});

it("explains disjoint team slots and shows the separate options without changing the review time", () => {
  mockBigBang = true;
  mockNextSlots.mockImplementation(({ sharedTime }) => ({
    data: sharedTime
      ? { platforms: [] }
      : {
          accounts: accounts.map((a, i) => ({
            accountId: a.id,
            platform: a.platform,
            scheduledFor: new Date(2031, 3, 7, 9 + i, 30).toISOString(),
          })),
        },
  }));
  mount(editForm(jest.fn()));
  expect(screen.getByText(/No shared slot/)).toBeTruthy();
  expect(screen.getByText(/LinkedIn · .*9:30/)).toBeTruthy();
  expect(screen.getByText(/X \(Twitter\) · .*10:30/)).toBeTruthy();
});

it("flags a previously applied slot when the new category needs another time", () => {
  mockBigBang = true;
  mockNextSlots.mockImplementation(({ categoryId }) => ({
    data: {
      platforms: accounts.map((a) => ({
        platform: a.platform,
        scheduledFor: new Date(2031, 3, 7, categoryId ? 15 : 9, 30).toISOString(),
      })),
    },
  }));
  mount(editForm(jest.fn()));
  fireEvent.click(screen.getByRole("button", { name: /Schedule for next slot/ }));
  fireEvent.click(screen.getByRole("radio", { name: "Team news" }));
  expect(screen.getByText(/Accounts or category changed/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Schedule for next slot/ }));
  expect(screen.queryByText(/Accounts or category changed/)).toBeNull();
});

describe("team delivery problems and guest reviews", () => {
  const review = {
    id: "rev",
    snapshot: post,
    requestedAt: "2030-01-02T09:00:00Z",
    requestedBy: "member",
    outcome: "approved",
    decidedAt: "2030-01-02T09:30:00Z",
    decidedBy: "member",
    deliveries: [] as Item["reviews"][number]["deliveries"],
  };
  const states = [
    { kind: "approved", id: "approved", name: "Approved", position: 2 },
    { kind: "draft", id: "draft", name: "Draft", position: 0 },
  ];
  const team = { ...workspace, states, member: { ...workspace.member, role: "Admin", approver: true } };
  const delivered = (delivery: Partial<Item["reviews"][number]["deliveries"][number]>, status = "failed"): Item => ({
    ...post,
    stateId: "approved",
    currentReviewId: "rev",
    deliveredAt: "2030-01-02T10:00:00Z",
    reviews: [
      {
        ...review,
        deliveries: [
          {
            id: "d1",
            status,
            errorMessage: "Unauthorized",
            accounts: [{ ...accounts[1], success: false, message: "Unauthorized", reconnect: true }],
            ...delivery,
          },
        ],
      },
    ],
  });

  it("lets an approver retry, reconnect, edit and delete a delivery that reached no platform", async () => {
    const run = jest.fn(async () => true);
    mount(createElement(PostDetail, { workspace: team, post: delivered({ unsent: true }), run, edit: jest.fn() }));
    for (const name of ["Edit post", "Move back to draft"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Reconnect X (Twitter)" }).getAttribute("href")).toBe(
      "/accounts?reconnect=x1&returnTo=%2Fposts%2Fpost1%3Fworkspace%3Dws1&workspace=ws1",
    );
    expect(screen.getAllByText("Unauthorized")).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(run).toHaveBeenCalledWith({ action: "retry", postId: "post1", reviewId: "rev" });
  });

  it("only offers a retry once part of the delivery is public", () => {
    mount(
      createElement(PostDetail, {
        workspace: team,
        post: delivered({ unsent: false }),
        run: jest.fn(),
        edit: jest.fn(),
      }),
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit post" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move back to draft" })).toBeNull();
  });

  it("keeps retry and reconnect from editors who cannot approve or connect", () => {
    const editor = { ...team, member: workspace.member };
    mount(createElement(PostDetail, { workspace: editor, post: delivered({}), run: jest.fn(), edit: jest.fn() }));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Reconnect X (Twitter)" })).toBeNull();
  });

  it("offers no retry when the platform may already have the post", () => {
    const unknown = { ...accounts[1], success: false, message: "Check the account", unknown: true };
    mount(
      createElement(PostDetail, {
        workspace: team,
        post: delivered({ accounts: [unknown] }),
        run: jest.fn(),
        edit: jest.fn(),
      }),
    );
    expect(screen.getByText("Check the account")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("names a disconnected account and retries only for the others", () => {
    const text = "This account was disconnected, so nothing was sent to it.";
    const gone = { id: "gone", platform: "linkedin", displayName: "Acme", username: null, success: false };
    const failedX = { ...accounts[1], success: false, message: "Unauthorized" };
    const show = (list: Item["reviews"][number]["deliveries"][number]["accounts"]) =>
      mount(
        createElement(PostDetail, {
          workspace: team,
          post: delivered({ accounts: list, errorMessage: "One or more accounts no longer exist." }),
          run: jest.fn(),
          edit: jest.fn(),
        }),
      );
    const disconnected = { ...gone, message: "One or more accounts no longer exist.", disconnected: true };
    const { unmount } = show([{ ...accounts[1], success: true }, disconnected]);
    expect(screen.getByText(/LinkedIn · Acme/)).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText("One or more accounts no longer exist.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    unmount();
    show([failedX, disconnected]);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows a delivery that is being sent as publishing", () => {
    mount(
      createElement(PostDetail, {
        workspace: team,
        post: delivered({ errorMessage: null, accounts: [accounts[1]] }, "pending"),
        run: jest.fn(),
        edit: jest.fn(),
      }),
    );
    expect(screen.getAllByText("Publishing")).toHaveLength(2);
    expect(screen.queryByText("Scheduled")).toBeNull();
  });

  it("names the guest who approved and does not call it a self-approval", () => {
    const guest = "guest:share1";
    const approved: Item = {
      ...post,
      stateId: "approved",
      currentReviewId: "rev",
      reviews: [{ ...review, requestedBy: guest, decidedBy: guest }],
      events: [
        {
          id: "e1",
          kind: "approved",
          body: "",
          actorId: guest,
          actorName: "Carla (guest)",
          createdAt: "2030-01-02T09:30:00Z",
          reviewId: "rev",
        },
      ],
    };
    mount(createElement(PostDetail, { workspace: team, post: approved, run: jest.fn(), edit: jest.fn() }));
    expect(screen.queryByText("Self-approved")).toBeNull();
    expect(screen.queryByText(/Former member/)).toBeNull();
    expect(screen.queryByText(/Submitted ·/)).toBeNull();
    expect(screen.getByText(/Last decision · Carla \(guest\)/)).toBeTruthy();
  });
});
