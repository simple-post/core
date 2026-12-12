import { googleBusinessRequestSchema } from "@simple-post/sdk/googlebusiness";
import { z } from "zod";

import {
  apiKeyErrorResponses,
  apiKeySecurity,
  basicErrorResponses,
  defineRoute,
  jsonResponse,
} from "../openapi/helpers.js";

export default defineRoute({
  path: "/api/v1/googlebusiness",
  methods: {
    post: {
      operationId: "googleBusinessOperation",
      tags: ["Google Business Profile"],
      summary: "Use a private operator-owned Google Business Profile location",
      description:
        "Private installations only. Account and location must match the configured destination. Use confirmed=true only with explicit approval. Check changes manually after an uncertain response.",
      security: apiKeySecurity,
      requestBody: {
        required: true,
        content: { "application/json": { schema: z.union(googleBusinessRequestSchema.options.slice(2)) } },
      },
      responses: {
        "200": jsonResponse("Live Google result for the specified action.", z.record(z.string(), z.unknown())),
        ...apiKeyErrorResponses,
        ...basicErrorResponses,
      },
    },
  },
});
