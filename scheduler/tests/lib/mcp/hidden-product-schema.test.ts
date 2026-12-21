import { z } from "zod";

import { sourceCopy } from "@/lib/i18n/source-copy";
import { localizeStandardSchema } from "@/lib/i18n/standard-schema";
import { filterToolFields } from "@/lib/mcp/filter-tool-fields";
it("omits gated product fields from nested input and output contracts without mutating enabled schemas", () => {
  const schema = z.object({ content: z.array(z.object({ productTags: z.array(z.string()), locationId: z.string() })) });
  const options = { target: "draft-2020-12" as const };
  const hidden = localizeStandardSchema(schema, sourceCopy, new Set(["productTags"]))["~standard"].jsonSchema;
  for (const render of [hidden.input, hidden.output]) {
    const json = JSON.stringify(render(options));
    expect(json).not.toContain("productTags");
    expect(json).toContain("locationId");
  }
  expect(JSON.stringify(localizeStandardSchema(schema, sourceCopy)["~standard"].jsonSchema.input(options))).toContain(
    "productTags",
  );
});

it("removes nested product tags from structured results without modifying saved data", () => {
  const post = { options: [{ productTags: [{ id: "abc" }], locationId: "123" }] };
  expect(filterToolFields(post, new Set(["productTags"]))).toEqual({ options: [{ locationId: "123" }] });
  expect(post.options[0].productTags).toHaveLength(1);
});
