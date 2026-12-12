import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { DiscourseConnectRequestSchema, DiscourseConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/discourse",
  methods: {
    post: {
      operationId: "connectDiscourse",
      tags: ["Connect"],
      summary: "Connect a Discourse destination",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: DiscourseConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("Discourse connected.", DiscourseConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
