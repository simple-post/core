import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { MisskeyConnectRequestSchema, MisskeyConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/misskey",
  methods: {
    post: {
      operationId: "connectMisskey",
      tags: ["Connect"],
      summary: "Connect a Misskey account",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: MisskeyConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("Misskey connected.", MisskeyConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
