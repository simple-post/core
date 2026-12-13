import type { NextRequest } from "next/server";

import { createPost } from "@/lib/posting/create-post";
import { listPosts } from "@/lib/posting/list-posts-http";
import { createPostingProgressStream, wantsPostingProgress } from "@/lib/posting/progress-stream";

export async function GET(req: NextRequest) {
  return listPosts(req, false);
}

// POST /api/v1/posts - Create a new post
export async function POST(req: NextRequest) {
  if (wantsPostingProgress(req)) {
    return createPostingProgressStream((onResult) => createPost(req, { onPostingResult: onResult }));
  }

  return createPost(req);
}
