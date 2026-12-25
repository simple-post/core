"use client";
import type { ComponentProps, ComponentType, ReactNode } from "react";

import { Feature } from "@prisma/client";

import { BigBangSchedulePicker } from "@/components/scheduling/bigbang-schedule-picker";
import { CategoryFilterChips } from "@/components/scheduling/category-filter-chips";
import { PostCategoryBadge } from "@/components/scheduling/post-category-badge";
import { useFeatures } from "@/hooks/use-features";
import { useCategories } from "@/hooks/use-scheduling";
import { resolveCategoryFilter } from "@/lib/category-filter";
import type { SlotPrefill } from "@/lib/scheduling/slot-link";

import { PostDetail } from "./detail";
import { TeamPosts } from "./team-posts";
import { WorkspaceCalendar } from "./workspace-calendar";

import type { Workspace } from "./types";

// Team workspace views shared by the web app and the MCP App. The caller owns navigation.

/** The dashboard: category filter, calendar and post lists. */
export function TeamDashboardView({
  workspace: w,
  Layout,
  category,
  setCategory,
  tab,
  setTab,
  open,
  create,
  afterCalendar,
  notice,
}: {
  workspace: Workspace;
  Layout: ComponentType<{ calendar: ReactNode; children: ReactNode }>;
  category: string | null;
  setCategory: (category: string | null) => void;
  tab: string | null;
  setTab: (tab: string) => void;
  open: (postId: string) => void;
  /** Absent when the member cannot create posts. `slot` is set when an open posting slot was chosen. */
  create?: (day: Date, slot?: SlotPrefill) => void;
  afterCalendar?: ReactNode;
  notice?: ReactNode;
}) {
  const bigBang = useFeatures().hasFeature(Feature.BIGBANG);
  const categories = useCategories(w.id, bigBang);
  const filter = bigBang ? resolveCategoryFilter(category, categories.data) : null;
  const workspace = filter
    ? {
        ...w,
        posts: w.posts.filter((post) => (post.categoryId ?? "none") === filter),
        threadsScheduleMarkers: filter === "none" ? w.threadsScheduleMarkers : [],
      }
    : w;
  return (
    <Layout
      calendar={
        <>
          {bigBang && !!categories.data?.length && (
            <CategoryFilterChips categories={categories.data} value={filter} onChange={setCategory} />
          )}
          <WorkspaceCalendar
            categoryFilter={filter}
            workspace={workspace}
            open={open}
            create={
              create &&
              ((day, slot) =>
                create(
                  day,
                  slot && {
                    category: filter === "none" ? null : filter,
                    accountIds: slot.accountIds ?? [],
                    platforms: slot.platforms ?? [],
                  },
                ))
            }
          />
          {afterCalendar}
        </>
      }>
      {notice}
      <TeamPosts key={filter} workspace={workspace} selectedTab={tab} setTab={setTab} />
    </Layout>
  );
}

/** One post with its category and the workspace's own schedule picker. */
export function TeamPostView(props: Omit<ComponentProps<typeof PostDetail>, "renderPicker">) {
  const { workspace: w, post } = props;
  const bigBang = useFeatures().hasFeature(Feature.BIGBANG);
  const categories = useCategories(w.id, bigBang && !!post.categoryId);
  return (
    <>
      {bigBang && (
        <PostCategoryBadge className="mb-3" category={categories.data?.find((c) => c.id === post.categoryId)} />
      )}
      <PostDetail
        {...props}
        key={post.id}
        renderPicker={
          bigBang
            ? (picker) => (
                <BigBangSchedulePicker
                  {...picker}
                  workspaceId={w.id}
                  scheduling={{ categoryId: post.categoryId ?? null }}
                  accounts={post.variants.flatMap((v) =>
                    v.accountId ? [{ id: v.accountId, platform: v.platform }] : [],
                  )}
                />
              )
            : undefined
        }
      />
    </>
  );
}
