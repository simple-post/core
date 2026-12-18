import * as z from "zod";

import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { PostingSlotsEnvelopeSchema, ScopedPostingSlotsRequestSchema } from "@/lib/openapi/schemas";

export default defineRoute({
  path: "/api/v1/posting-slots",
  methods: {
    get: {
      operationId: "getPostingSlots",
      tags: ["Posts"],
      summary: "Get posting time slots",
      description:
        "Lists the user's recurring weekly posting time slots (local wall-clock times). `scopes` (platform and category specific slots) and the `workspace` parameter require the advanced scheduling (BIGBANG) feature; `workspace` returns 403 otherwise.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          workspace: z
            .string()
            .optional()
            .describe("Team workspace id. Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise."),
        }),
      },
      responses: {
        "200": jsonResponse("Current posting time slots.", PostingSlotsEnvelopeSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
    put: {
      operationId: "updatePostingSlots",
      tags: ["Posts"],
      summary: "Replace posting time slots",
      description:
        "Replaces the general recurring weekly posting time slots only; platform and category specific slots are left untouched. Replacing a single platform and/or category scope, or a team workspace's slots (workspace Admin) with `workspace`, requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          workspace: z
            .string()
            .optional()
            .describe("Team workspace id. Requires the advanced scheduling (BIGBANG) feature; returns 403 otherwise."),
        }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: ScopedPostingSlotsRequestSchema,
          },
        },
      },
      responses: {
        "200": jsonResponse("Updated posting time slots.", PostingSlotsEnvelopeSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
