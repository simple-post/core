import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { HiveConnectRequestSchema, HiveConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/hive",
  methods: {
    post: {
      operationId: "connectHive",
      tags: ["Connect"],
      summary: "Connect a Hive destination",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: HiveConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("Hive connected.", HiveConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
