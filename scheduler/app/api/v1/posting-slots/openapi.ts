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
        "Lists the user's recurring weekly posting time slots (local wall-clock times). Accounts with advanced scheduling also get `scopes` (platform and category specific slots) and can read a team workspace with `workspace`.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          workspace: z.string().optional().describe("Team workspace id. Advanced scheduling only."),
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
        "Replaces the general recurring weekly posting time slots only; platform and category specific slots are left untouched. Accounts with advanced scheduling can replace a single platform and/or category scope, or a team workspace's slots (workspace Admin) with `workspace`.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          workspace: z.string().optional().describe("Team workspace id. Advanced scheduling only."),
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
