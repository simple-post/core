import * as z from "zod";

import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { PostsEnvelopeSchema } from "@/lib/openapi/schemas";

export default defineRoute({
  path: "/api/v1/posts/calendar",
  methods: {
    get: {
      operationId: "listCalendarPosts",
      tags: ["Posts"],
      summary: "List posts for a calendar range",
      description:
        "Returns non-draft posts scheduled between from (inclusive) and to (exclusive) without pagination. The range must be at most 62 days. Posts with per-account times (advanced scheduling) are included when any of their times falls inside the range.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          from: z.iso.datetime({ offset: true }),
          to: z.iso.datetime({ offset: true }),
          category: z
            .string()
            .optional()
            .describe(
              "A category id, or `none` for uncategorized posts. Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise.",
            ),
        }),
      },
      responses: {
        "200": jsonResponse(
          "Posts scheduled inside the requested range.",
          PostsEnvelopeSchema.pick({ posts: true }).extend({
            threadsSchedules: z.array(
              z.object({
                id: z.string(),
                handle: z.string(),
                message: z.string(),
                scheduledFor: z.iso.datetime(),
                threadsUrl: z.url(),
              }),
            ),
          }),
        ),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
