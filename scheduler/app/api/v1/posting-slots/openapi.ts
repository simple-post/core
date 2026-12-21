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
        "Lists weekly posting times in local time. Each scope applies to an account, a category, both or the whole workspace.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          workspace: z.string().optional().describe("Team workspace id."),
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
        "Replaces only the specified weekly slots. Omit accountId and categoryId to replace general slots. Only admins can change slots in a team workspace.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          workspace: z.string().optional().describe("Team workspace id."),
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
