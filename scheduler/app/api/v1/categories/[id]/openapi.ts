import * as z from "zod";

import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { PostCategorySchema, SuccessSchema, UpdatePostCategoryRequestSchema } from "@/lib/openapi/schemas";

export default defineRoute({
  path: "/api/v1/categories/{id}",
  methods: {
    patch: {
      operationId: "updatePostCategory",
      tags: ["Posts"],
      summary: "Update a post category",
      description:
        "Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise. Renames, recolors or repositions a category.",
      security: userAuthSecurity,
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: UpdatePostCategoryRequestSchema } },
      },
      responses: {
        "200": jsonResponse("Updated category.", z.object({ category: PostCategorySchema })),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
    delete: {
      operationId: "deletePostCategory",
      tags: ["Posts"],
      summary: "Delete a post category",
      description:
        "Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise. Posts in the category become uncategorized and the category's posting slots are removed.",
      security: userAuthSecurity,
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": jsonResponse("Category deleted.", SuccessSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
