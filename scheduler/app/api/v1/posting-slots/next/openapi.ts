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
      summary: "Get the next free posting slot per account",
      description:
        "Finds a free time for each account. Slot settings apply in order of priority — category and account together, category, account, then general. A scheduled post reserves the time for its own accounts across categories. Read accounts for individual times, even on the same platform.",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          accountIds: z.string().describe("Comma-separated account ids."),
          categoryId: z.string().optional().describe("Post category whose slots apply first."),
          timeZone: z.string().optional().describe("IANA timezone. Defaults to the account timezone preference."),
          after: z.string().datetime().optional().describe("Only consider slots after this UTC timestamp."),
          sharedTime: z.literal("1").optional().describe("Find a time shared by all selected accounts."),
          excludePostId: z.string().optional().describe("A post being edited, so it does not block its own slot."),
          workspace: z.string().optional().describe("Team workspace id."),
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
