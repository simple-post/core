import { z } from "zod";

import {
  redirectResponse,
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { DiscordConnectRequestSchema, DiscordConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/discord",
  methods: {
    get: {
      operationId: "startDiscordInstall",
      tags: ["Connect"],
      summary: "Start Discord server authorization in a browser",
      security: userAuthSecurity,
      requestParams: {
        query: z.object({
          intent: z.enum(["mode", "link", "install"]).optional(),
          workspace: z.string().optional(),
          handoffToken: z.string().optional(),
          reconnectAccountId: z.string().optional(),
        }),
      },
      responses: {
        "200": jsonResponse(
          "Discord deployment mode or user-bound browser link.",
          z.union([z.object({ mode: z.enum(["managed", "manual", "incomplete"]) }), z.object({ url: z.url() })]),
        ),
        "302": redirectResponse("Continue to Discord to choose a server."),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
    post: {
      operationId: "connectDiscord",
      tags: ["Connect"],
      summary: "Connect a Discord destination",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: DiscordConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("Discord connected.", DiscordConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
