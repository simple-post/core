"use client";

import { useEffect, useRef, useState } from "react";

import { useSearchParams, useRouter } from "next/navigation";

import { Feature } from "@prisma/client";

import { TrialBanner } from "@/components/billing/trial-banner";
import { DashboardStatusTabs } from "@/components/dashboard-status-tabs";
import { FeedbackPromptHost } from "@/components/feedback/feedback-prompt-host";
import { OnboardingModal } from "@/components/onboarding/onboarding-modal";
import { PostInspiration } from "@/components/post-inspiration";
import { PostsDashboard } from "@/components/posts-dashboard";
import { PostsList } from "@/components/posts-list";
import { ScheduleCalendar } from "@/components/schedule-calendar";
import { CategoryFilterChips } from "@/components/scheduling/category-filter-chips";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { useFeatures } from "@/hooks/use-features";
import { usePostCounts } from "@/hooks/use-posts";
import { useCategories } from "@/hooks/use-scheduling";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { useSession } from "@/lib/auth/auth-client";
import { buildDashboardHref, parseCategoryFilter, resolveCategoryFilter } from "@/lib/category-filter";
import { takeFeedbackMoment } from "@/lib/feedback/client";

type TimelineTabType = "drafts" | "scheduled" | "past" | "failed";
const TIMELINE_TABS = new Set<TimelineTabType>(["drafts", "scheduled", "past", "failed"]);
const FAILED_SEEN_STORAGE_KEY_PREFIX = "simplepost:dashboard:last-seen-failed-at:v1";
function getTimelineTabFromParam(value: string | null): TimelineTabType | null {
  if (!value) return null;
  if (value === "published" || value === "posted") return "past";
  return TIMELINE_TABS.has(value as TimelineTabType) ? (value as TimelineTabType) : null;
}

export default function Dashboard() {
  const id = useWorkspaceScope().id;
  return id ? <TeamScreen key={id} id={id} view="dashboard" /> : <PersonalDashboard />;
}
function PersonalDashboard() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const tabParam = searchParams.get("tab");
  const { data: session } = useSession();
  const { hasFeature, isPending: featuresPending } = useFeatures();
  const bigbang = hasFeature(Feature.BIGBANG);
  const { data: categories } = useCategories(null, bigbang);
  // Category filter (BIGBANG): `?category=<id>|none`. A shared link keeps its
  // filter while the feature check is still loading.
  const categoryParam = searchParams.get("category");
  const categoryFilter =
    bigbang || (featuresPending && parseCategoryFilter(categoryParam))
      ? resolveCategoryFilter(categoryParam, bigbang ? categories : undefined)
      : null;
  const showCategoryChips = bigbang && !!categories && categories.length > 0;
  // Unfiltered counts keep the "new failures" indicator independent of the filter.
  const { data: postCounts } = usePostCounts();
  const { data: filteredPostCounts } = usePostCounts(categoryFilter);
  const tabCounts = (categoryFilter ? filteredPostCounts : postCounts)?.counts;

  const [activeTab, setActiveTab] = useState<TimelineTabType>(getTimelineTabFromParam(tabParam) ?? "drafts");
  const [lastSeenFailedAt, setLastSeenFailedAt] = useState<string | null>(null);
  const [feedbackMoment, setFeedbackMoment] = useState<"post_scheduled" | undefined | null>(null);
  const [draftsPage, setDraftsPage] = useState(1);
  const [scheduledPage, setScheduledPage] = useState(1);
  const [postedPage, setPostedPage] = useState(1);
  const [failedPage, setFailedPage] = useState(1);
  const [draftsPageSize, setDraftsPageSize] = useState(25);
  const [scheduledPageSize, setScheduledPageSize] = useState(25);
  const [postedPageSize, setPostedPageSize] = useState(25);
  const [failedPageSize, setFailedPageSize] = useState(25);
  const failedSeenStorageKey = session?.user?.id ? `${FAILED_SEEN_STORAGE_KEY_PREFIX}:${session.user.id}` : null;
  const latestFailedAt = postCounts?.latestFailedAt ?? null;
  const failedCount = postCounts?.counts.failed ?? 0;
  const hasUnseenFailed =
    activeTab !== "failed" &&
    failedCount > 0 &&
    Boolean(latestFailedAt && (!lastSeenFailedAt || latestFailedAt > lastSeenFailedAt));

  // The composer leaves a one-time marker after a successful schedule.
  // Read it once, even when effects run twice in development.
  const momentRead = useRef(false);
  useEffect(() => {
    if (momentRead.current) return;
    momentRead.current = true;
    setFeedbackMoment(takeFeedbackMoment());
  }, []);

  useEffect(() => {
    if (!failedSeenStorageKey) {
      setLastSeenFailedAt(null);
      return;
    }

    setLastSeenFailedAt(window.localStorage.getItem(failedSeenStorageKey));
  }, [failedSeenStorageKey]);

  useEffect(() => {
    const timelineTab = getTimelineTabFromParam(tabParam);

    if (timelineTab) {
      setActiveTab(timelineTab);

      // Keep old links working, but leave the canonical tab in the URL so
      // navigating back from a post restores the same dashboard section.
      if (tabParam !== timelineTab) {
        router.replace(buildDashboardHref(searchParams, { tab: timelineTab }), { scroll: false });
      }
      return;
    }

    setActiveTab("drafts");
    if (tabParam) {
      router.replace(buildDashboardHref(searchParams, { tab: "drafts" }), { scroll: false });
    }
  }, [tabParam, router, searchParams]);

  useEffect(() => {
    if (activeTab !== "failed" || !failedSeenStorageKey || !latestFailedAt) {
      return;
    }

    window.localStorage.setItem(failedSeenStorageKey, latestFailedAt);
    setLastSeenFailedAt(latestFailedAt);
  }, [activeTab, failedSeenStorageKey, latestFailedAt]);

  const handleTabChange = (value: string) => {
    const nextTab = value as TimelineTabType;
    setActiveTab(nextTab);
    router.replace(buildDashboardHref(searchParams, { tab: nextTab }), { scroll: false });
  };

  const handleCategoryChange = (value: string | null) => {
    setDraftsPage(1);
    setScheduledPage(1);
    setPostedPage(1);
    setFailedPage(1);
    router.replace(buildDashboardHref(searchParams, { tab: activeTab, category: value }), { scroll: false });
  };

  return (
    <PostsDashboard
      notices={
        <>
          <TrialBanner />
          <OnboardingModal />
          {feedbackMoment !== null && (
            <FeedbackPromptHost
              keys={["first_publish_result", "first_post_scheduled", "planning_view"]}
              moment={feedbackMoment}
            />
          )}
        </>
      }
      filters={
        showCategoryChips ? (
          <CategoryFilterChips categories={categories} value={categoryFilter} onChange={handleCategoryChange} />
        ) : undefined
      }
      calendar={
        <>
          <ScheduleCalendar category={categoryFilter} />
          <PostInspiration />
        </>
      }>
      <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
        <DashboardStatusTabs counts={tabCounts} hasUnseenFailed={hasUnseenFailed} />
        <TabsContent value="drafts" className="mt-0">
          <PostsList
            type="drafts"
            page={draftsPage}
            pageSize={draftsPageSize}
            onPageChange={setDraftsPage}
            onPageSizeChange={setDraftsPageSize}
            category={categoryFilter}
            showCategory={bigbang}
          />
        </TabsContent>

        <TabsContent value="scheduled" className="mt-0">
          <PostsList
            type="scheduled"
            page={scheduledPage}
            pageSize={scheduledPageSize}
            onPageChange={setScheduledPage}
            onPageSizeChange={setScheduledPageSize}
            category={categoryFilter}
            showCategory={bigbang}
          />
        </TabsContent>

        <TabsContent value="past" className="mt-0">
          <PostsList
            type="past"
            page={postedPage}
            pageSize={postedPageSize}
            onPageChange={setPostedPage}
            onPageSizeChange={setPostedPageSize}
            category={categoryFilter}
            showCategory={bigbang}
          />
        </TabsContent>

        <TabsContent value="failed" className="mt-0">
          <PostsList
            type="failed"
            page={failedPage}
            pageSize={failedPageSize}
            onPageChange={setFailedPage}
            onPageSizeChange={setFailedPageSize}
            category={categoryFilter}
            showCategory={bigbang}
          />
        </TabsContent>
      </Tabs>
    </PostsDashboard>
  );
}
