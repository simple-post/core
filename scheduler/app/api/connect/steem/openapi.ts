import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { SteemConnectRequestSchema, SteemConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/steem",
  methods: {
    post: {
      operationId: "connectSteem",
      tags: ["Connect"],
      summary: "Connect a Steem account",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: SteemConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("Steem connected.", SteemConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
