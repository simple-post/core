import * as z from "zod";

import {
  apiKeyErrorResponses,
  apiKeySecurity,
  basicErrorResponses,
  defineRoute,
  jsonResponse,
} from "../openapi/helpers.js";

const page = z.strictObject({
  accountId: z.string().min(1).max(200),
  postId: z.string().min(1).max(1000),
  cursor: z.string().min(1).max(2048).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
const selected = page.extend({ itemId: z.string().min(1).max(1000) });
export const inboxRequests = {
  list: page,
  reply: selected.extend({ text: z.string().trim().min(1).max(5000) }),
  like: selected,
};

const descriptions = {
  list: "List a page of comments for a native post ID and a configured account.",
  reply: "Reply to a comment on the specified page. Pass the same post ID, cursor and limit as the list request.",
  like: "Like a comment on the specified page with the configured account.",
};

export const inboxRoutes = (Object.keys(inboxRequests) as Array<keyof typeof inboxRequests>).map((action) =>
  defineRoute({
    path: "/api/v1/inbox/" + action,
    methods: {
      post: {
        operationId: "inbox_" + action,
        tags: ["Inbox"],
        summary: descriptions[action],
        security: apiKeySecurity,
        requestBody: { required: true, content: { "application/json": { schema: inboxRequests[action] } } },
        responses: {
          "200": jsonResponse(
            "Check ok before consuming data. Never automatically repeat an uncertain write.",
            z.union([
              z.object({ ok: z.literal(true), data: z.record(z.string(), z.unknown()) }),
              z.object({
                ok: z.literal(false),
                error: z.object({ code: z.string(), message: z.string(), retryAfterSeconds: z.number().optional() }),
              }),
            ])
          ),
          ...apiKeyErrorResponses,
          ...basicErrorResponses,
        },
      },
    },
  })
);
