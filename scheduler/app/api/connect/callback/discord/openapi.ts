import { z } from "zod";

import { defineRoute, redirectResponse } from "@/lib/openapi/helpers";

export default defineRoute({
  path: "/api/connect/callback/discord",
  methods: {
    get: {
      operationId: "completeDiscordInstall",
      tags: ["Connect"],
      summary: "Verify the Discord server and open the channel picker",
      requestParams: {
        query: z.object({ state: z.string(), code: z.string().optional(), error: z.string().optional() }),
      },
      responses: { "302": redirectResponse("Open channel selection or return to Accounts.") },
    },
  },
});
