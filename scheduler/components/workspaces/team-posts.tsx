"use client";

import { useState } from "react";

import { ClipboardCheck } from "lucide-react";

import { DashboardStatusTabs, TabCountBadge } from "@/components/dashboard-status-tabs";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { PostCardView } from "@/components/visual/post-card";
import { PostListFooter } from "@/components/visual/posts-pagination";
import { SectionLink as Link } from "@/components/visual/section-link";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { variantMedia } from "./preview";
import { deliveryStatus, displayDate, workspacePostStatus, type Item, type Workspace } from "./types";
import { workspaceHref } from "./workspace-href";

export function TeamPosts({
  workspace,
  selectedTab,
  setTab,
}: {
  workspace: Workspace;
  selectedTab?: string | null;
  setTab: (tab: string) => void;
}) {
  const { copy, locale } = useUiCopy();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const href = (path: string) => workspaceHref(path, workspace.id);
  const postHref = (id: string) => href("/posts/" + encodeURIComponent(id));
  const statusTab = { draft: "drafts", scheduled: "scheduled", published: "past", failed: "failed" } as const;
  const counts = { drafts: 0, approvals: 0, scheduled: 0, past: 0, failed: 0 };
  const reviewState = workspace.states.find((s) => s.kind === "review");
  const postTab = (post: Item) => {
    const status = deliveryStatus(post);
    if (status === "canceled") return null;
    return post.stateId === reviewState?.id ? "approvals" : statusTab[status];
  };
  for (const post of workspace.posts) {
    const tab = postTab(post);
    if (tab) counts[tab]++;
  }
  const requested = selectedTab ?? "drafts";
  const tab = Object.hasOwn(counts, requested) ? requested : "drafts";
  const posts = workspace.posts.filter((post) => postTab(post) === tab);
  const totalPages = Math.ceil(posts.length / pageSize);
  const currentPage = Math.max(1, Math.min(totalPages, page));

  return (
    <Tabs
      value={tab}
      onValueChange={(t) => {
        setPage(1);
        setTab(t);
      }}>
      <DashboardStatusTabs
        counts={counts}
        extra={[
          {
            id: "approvals",
            label: copy("Needs Review"),
            icon: <ClipboardCheck className="hidden h-3.5 w-3.5 sm:block" />,
            badge: (
              <TabCountBadge
                tone={counts.approvals ? "danger" : "default"}
                count={counts.approvals}
                className="ml-0 sm:ml-1"
              />
            ),
          },
        ]}
      />
      <TabsContent value={tab} className="mt-0 space-y-3">
        {posts.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((p) => (
          <Link
            key={p.id}
            className="block"
            href={tab === "approvals" ? href("/posts/" + p.id + "?review=1") : postHref(p.id)}>
            <PostCardView
              post={{
                message: p.variants[0]?.caption || p.title,
                status: deliveryStatus(p),
                media: variantMedia(workspace.id, workspace.files, p.variants[0]),
              }}
              draftLabel={workspacePostStatus(workspace, p, p, copy).label}
              platforms={p.variants.map((v) => v.platform)}
              dateLabel={p.plannedAt ? displayDate(p.plannedAt, locale) : copy("Unscheduled")}
              accountLabels={p.variants.map((v) => v.destination?.label).filter((name): name is string => !!name)}
            />
          </Link>
        ))}
        {posts.length > 0 && (
          <PostListFooter
            pagination={{
              totalPages,
              total: posts.length,
              limit: pageSize,
              page: currentPage,
              hasNextPage: currentPage < totalPages,
              hasPreviousPage: currentPage > 1,
            }}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        )}
        {posts.length === 0 && (
          <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {tab === "approvals" ? copy("No posts awaiting approval.") : copy("No posts in this view.")}
          </p>
        )}
      </TabsContent>
    </Tabs>
  );
}
