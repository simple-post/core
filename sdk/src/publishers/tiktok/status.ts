import { parse } from "lossless-json";

// TikTok returns public post IDs as unquoted int64s. Axios's default JSON
// parser would round them before the publisher or analytics could read them.
export function parseTikTokStatus(body: unknown): unknown {
  if (typeof body !== "string" || !body.trimStart().startsWith("{")) return body;
  return parse(body, null, (text) => {
    const value = Number(text);
    return Number.isInteger(value) && !Number.isSafeInteger(value) ? text : value;
  });
}
