import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";
import { PeerTubeConnectRequestSchema, PeerTubeConnectResponseSchema } from "@/lib/openapi/schemas";
export default defineRoute({
  path: "/api/connect/peertube",
  methods: {
    post: {
      operationId: "connectPeerTube",
      tags: ["Connect"],
      summary: "Connect a PeerTube account",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: PeerTubeConnectRequestSchema } } },
      responses: {
        "200": jsonResponse("PeerTube connected.", PeerTubeConnectResponseSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
