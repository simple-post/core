import { googleBusinessHandoffSchema } from "@simple-post/sdk/googlebusiness";

import { googleBusinessTokenSchema } from "@/lib/googlebusiness/handoff";
import { basicErrorResponses, defineRoute, jsonResponse, userAuthErrorResponses } from "@/lib/openapi/helpers";

export default defineRoute({
  path: "/api/connect/googlebusiness",
  methods: {
    post: {
      operationId: "openGoogleBusinessHandoff",
      tags: ["Connect"],
      summary: "Load a Google Business Profile handoff in its owner's browser session",
      security: [{ cookieAuth: [] }],
      requestBody: { required: true, content: { "application/json": { schema: googleBusinessTokenSchema } } },
      responses: {
        "200": jsonResponse("Draft or selected task. No Google API request is made.", googleBusinessHandoffSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
