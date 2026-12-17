import type { PlanSummary } from "@/lib/media-series/plan";

import type { Album } from "./client";

export function visibleAlbums(albums: Album[], plans: PlanSummary[], current: string, now = Date.now()) {
  // The runner finishes as soon as the calendar accepts a batch. Those
  // albums stay active until the last scheduled post leaves the calendar.
  const active = new Set(
    plans
      .filter(
        (p) =>
          p.status === "active" ||
          (p.status === "done" && p.action === "schedule" && !!p.lastSlot && Date.parse(p.lastSlot) > now),
      )
      .map((p) => p.albumId),
  );
  const started = new Set(plans.map((p) => p.albumId));
  const series = albums.filter((a) => a.series && (a.id === current || active.has(a.id) || !started.has(a.id)));
  return [...series, ...albums.filter((a) => !a.series)];
}
