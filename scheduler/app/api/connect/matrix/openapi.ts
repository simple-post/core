import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { MatrixConnectRequestSchema, MatrixConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/matrix",
  methods: {
    post: {
      operationId: "connectMatrix",
      tags: ["Connect"],
      summary: "Connect a Matrix destination",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: MatrixConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("Matrix connected.", MatrixConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
