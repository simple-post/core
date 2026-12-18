import { type NextRequest, NextResponse } from "next/server";

import { PostsModel } from "@/lib/db";
import { analyticsRequestSession } from "@/lib/post-analytics/http/request-session";
import { categoryFilterFromSearchParams } from "@/lib/scheduling/access";
import { handleApiError } from "@/lib/utils/errors";
import { externalPostListFilter, isExternalRestSession } from "@/lib/youtube/api-access";

// GET /api/v1/posts - Get all posts (drafts, scheduled, past, and failed) with pagination
export async function listPosts(req: NextRequest, web: boolean) {
  try {
    const session = await analyticsRequestSession(req, web, {});
    const repository = new PostsModel(
      session.user.id,
      isExternalRestSession(session) ? await externalPostListFilter(session.user.id) : undefined,
    );
    const { searchParams } = new URL(req.url);
    const type = searchParams.get("type") || "all";
    const page = Math.max(1, Number.parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(100, Math.max(1, Number.parseInt(searchParams.get("limit") || "25", 10)));

    const category = await categoryFilterFromSearchParams(session.user.id, searchParams);
    const paginationOptions = { page, limit, ...(category ? { category } : {}) };

    switch (type) {
      case "counts": {
        return NextResponse.json(await repository.getPostCounts(category ? { category } : {}), {
          headers: {
            "Cache-Control": "private, no-store",
          },
        });
      }
      case "scheduled": {
        const result = await repository.getScheduledPosts(paginationOptions);
        return NextResponse.json({ posts: result.data, pagination: result.pagination });
      }
      case "drafts": {
        const result = await repository.getDraftPosts(paginationOptions);
        return NextResponse.json({ posts: result.data, pagination: result.pagination });
      }
      case "past": {
        const result = await repository.getPastPosts(paginationOptions, web);
        return NextResponse.json({ posts: result.data, pagination: result.pagination });
      }
      case "failed": {
        const result = await repository.getFailedPosts(paginationOptions);
        return NextResponse.json({ posts: result.data, pagination: result.pagination });
      }
      default: {
        // For "all" type, we don't support pagination - return all posts
        const [drafts, scheduled, past, failed] = await Promise.all([
          repository.getDraftPosts({ ...paginationOptions, page: 1, limit: 1000 }),
          repository.getScheduledPosts({ ...paginationOptions, page: 1, limit: 1000 }),
          repository.getPastPosts({ ...paginationOptions, page: 1, limit: 1000 }, web),
          repository.getFailedPosts({ ...paginationOptions, page: 1, limit: 1000 }),
        ]);
        const posts = [...drafts.data, ...scheduled.data, ...past.data, ...failed.data];
        return NextResponse.json({ posts });
      }
    }
  } catch (error) {
    return handleApiError(error, req);
  }
}
