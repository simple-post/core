import { type NextRequest, NextResponse } from "next/server";

import { PostsModel } from "@/lib/db";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { requireReadAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { categoryFilterFromSearchParams } from "@/lib/scheduling/access";
import { listThreadsScheduleMarkers } from "@/lib/threads-schedule-markers";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { externalPostListFilter, isExternalRestSession } from "@/lib/youtube/api-access";

export const dynamic = "force-dynamic";

// Range cap so a bad client can't request years of posts.
const MAX_RANGE_DAYS = 62;

function parseRangeValue(value: string | null, name: string): Date {
  if (!value) {
    throw new BadRequestError(serverMessage("{{name}} is required.", { name: String(name) }));
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestError(serverMessage("{{name}} must be a valid ISO 8601 datetime.", { name: String(name) }));
  }

  return date;
}

// GET /api/v1/posts/calendar - Non-draft posts scheduled inside [from, to),
// unpaginated, for the dashboard calendar.
export async function GET(req: NextRequest) {
  try {
    const session = await requireReadAuth(req);
    const { searchParams } = new URL(req.url);
    const from = parseRangeValue(searchParams.get("from"), "from");
    const to = parseRangeValue(searchParams.get("to"), "to");

    if (to <= from) {
      throw new BadRequestError(serverMessage("to must be after from."));
    }
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 24 * 60 * 60 * 1000) {
      throw new BadRequestError(
        serverMessage("Calendar range must be at most {{MAX_RANGE_DAYS}} days.", {
          MAX_RANGE_DAYS: String(MAX_RANGE_DAYS),
        }),
      );
    }

    const external = isExternalRestSession(session);
    const repository = new PostsModel(
      session.user.id,
      external ? await externalPostListFilter(session.user.id) : undefined,
    );
    const category = await categoryFilterFromSearchParams(session.user.id, searchParams);
    const [posts, threadsSchedules] = await Promise.all([
      repository.getPostsBetween(from, to, category ? { category } : {}),
      listThreadsScheduleMarkers(session.user.id, from, to),
    ]);
    // Series names are private calendar labels. Keep the published caption untouched.
    const captionlessIds = external ? [] : posts.filter((post) => !post.message.trim()).map((post) => post.id);
    if (captionlessIds.length === 0 || !(await hasFeature(session.user.id, "MEDIA"))) {
      return NextResponse.json({ posts, threadsSchedules });
    }

    const outputs = await prisma.mediaSeriesOutput.findMany({
      where: { postId: { in: captionlessIds }, series: { userId: session.user.id, workspaceId: null } },
      select: { postId: true, series: { select: { name: true } } },
    });
    const names = new Map(outputs.map(({ postId, series }) => [postId, series.name]));
    return NextResponse.json({
      posts: posts.map((post) => (names.has(post.id) ? { ...post, seriesName: names.get(post.id) } : post)),
      threadsSchedules,
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
