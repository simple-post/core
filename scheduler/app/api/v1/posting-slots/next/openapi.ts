import * as z from "zod";

import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { NextPostingSlotsSchema } from "@/lib/openapi/schemas";

export default defineRoute({
  path: "/api/v1/posting-slots/next",
  methods: {
    get: {
      operationId: "getNextPostingSlots",
      tags: ["Posts"],
      summary: "Get the next free posting slot per platform",
      description:
        "Advanced scheduling only. Returns the next free slot for each platform of the selected accounts, using the category, platform and general posting slots in that order and skipping times another scheduled post already uses on the same platform. Accounts of one platform share one time.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          accountIds: z.string().describe("Comma-separated account ids."),
          categoryId: z.string().optional(),
          timeZone: z.string().optional().describe("IANA timezone. Defaults to the account timezone preference."),
          excludePostId: z.string().optional().describe("A post being edited, so it does not block its own slot."),
          workspace: z.string().optional(),
        }),
      },
      responses: {
        "200": jsonResponse("Next free slots.", NextPostingSlotsSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
