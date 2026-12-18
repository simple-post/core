import * as z from "zod";

import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { CreatePostCategoryRequestSchema, PostCategorySchema } from "@/lib/openapi/schemas";

const workspaceQuery = z.object({ workspace: z.string().optional().describe("Team workspace id.") });

export default defineRoute({
  path: "/api/v1/categories",
  methods: {
    get: {
      operationId: "listPostCategories",
      tags: ["Posts"],
      summary: "List post categories",
      description:
        "Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise. Lists the categories of the Personal workspace, or of a team workspace the user belongs to.",
      security: userAuthSecurity,
      requestParams: { query: workspaceQuery },
      responses: {
        "200": jsonResponse("Categories in display order.", z.object({ categories: z.array(PostCategorySchema) })),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
    post: {
      operationId: "createPostCategory",
      tags: ["Posts"],
      summary: "Create a post category",
      description:
        "Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise. Names are unique per workspace (case-insensitive), at most 40 characters; at most 20 categories per workspace. Team workspaces require an Admin.",
      security: userAuthSecurity,
      requestParams: { query: workspaceQuery },
      requestBody: {
        required: true,
        content: { "application/json": { schema: CreatePostCategoryRequestSchema } },
      },
      responses: {
        "201": jsonResponse("Created category.", z.object({ category: PostCategorySchema })),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
