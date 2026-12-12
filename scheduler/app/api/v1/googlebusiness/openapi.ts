import { googleBusinessHandoffSchema } from "@simple-post/sdk/googlebusiness";

import { googleBusinessLinkSchema } from "@/lib/googlebusiness/handoff";
import {
  basicErrorResponses,
  defineRoute,
  jsonResponse,
  userAuthErrorResponses,
  userAuthSecurity,
} from "@/lib/openapi/helpers";

export default defineRoute({
  path: "/api/v1/googlebusiness",
  methods: {
    post: {
      operationId: "prepareGoogleBusiness",
      tags: ["Accounts"],
      summary: "Open Google Business Profile in the signed-in user's browser",
      description:
        "Returns a 15-minute link for publication, post status, performance or review replies. Show the link unchanged. Google authorization, location selection and all Google operations take place in the browser.",
      security: userAuthSecurity,
      requestBody: { required: true, content: { "application/json": { schema: googleBusinessHandoffSchema } } },
      responses: {
        "200": jsonResponse("Requires manual action in the browser.", googleBusinessLinkSchema),
        ...userAuthErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
