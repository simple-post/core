/**
 * Browser-safe, live Google Business Profile operations. Google prohibits
 * programmatic access by third parties through a vendor's shared project.
 * Use a Google Identity Services token in the signed-in user's browser or
 * credentials from the operator's own approved project. Never cache results.
 */
import { z } from "zod";

export const GOOGLE_BUSINESS_SCOPE = "https://www.googleapis.com/auth/business.manage";
export const GOOGLE_BUSINESS_METRICS = [
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS",
  "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
  "BUSINESS_DIRECTION_REQUESTS",
  "CALL_CLICKS",
  "WEBSITE_CLICKS",
] as const;
export type GoogleBusinessMetric = (typeof GOOGLE_BUSINESS_METRICS)[number];

const id = z.string().regex(/^[1-9]\d{0,31}$/u);
const itemId = z.string().regex(/^[\w-]{1,512}$/u);
const timestamp = z.iso.datetime({ offset: true });
const cursor = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\p{Cc}\s]+$/u);
const page = { cursor: cursor.optional() };
const location = { accountId: id, locationId: id };
const publicUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!/^https:\/\//iu.test(value) || !URL.canParse(value) || /[\s\\]/u.test(value)) return false;
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/iu.test(url.hostname) &&
      !/\.(?:local|localhost|internal|lan|home)$/iu.test(url.hostname) &&
      ![...url.searchParams.keys()].some((key) =>
        /^(?:x-amz-.+|x-goog-.+|sig|signature|token|access_token|key|expires)$/iu.test(key),
      )
    );
  }, "Use a public HTTPS URL without credentials or expiring signatures.");

export const googleBusinessUpdateSchema = z.strictObject({
  summary: z.string().trim().min(1).max(1500),
  languageCode: z
    .string()
    .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/iu)
    .max(35)
    .optional(),
  photoUrl: publicUrl.optional(),
  callToAction: z
    .discriminatedUnion("actionType", [
      z.strictObject({ actionType: z.literal("CALL") }),
      z.strictObject({ actionType: z.enum(["BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP"]), url: publicUrl }),
    ])
    .optional(),
  scheduledTime: timestamp.optional(),
});
export type GoogleBusinessUpdate = z.infer<typeof googleBusinessUpdateSchema>;
export const googleBusinessRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("accounts"), parentAccountId: id.optional(), ...page }),
  z.strictObject({ action: z.literal("locations"), accountId: id, ...page }),
  z.strictObject({
    action: z.literal("publish"),
    ...location,
    update: googleBusinessUpdateSchema,
    confirmed: z.literal(true),
  }),
  z.strictObject({ action: z.literal("posts"), ...location, ...page }),
  z.strictObject({ action: z.literal("reviews"), ...location, ...page }),
  z.strictObject({
    action: z.literal("reply"),
    ...location,
    reviewId: itemId,
    expectedReviewTime: timestamp,
    expectedReplyTime: timestamp.optional(),
    text: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .refine((value) => new TextEncoder().encode(value).length <= 4096, "Use at most 4,096 UTF-8 bytes."),
    confirmed: z.literal(true),
  }),
  z.strictObject({ action: z.literal("performance"), ...location, start: z.iso.date(), end: z.iso.date() }),
]);
export type GoogleBusinessRequest = z.infer<typeof googleBusinessRequestSchema>;

type Json = Record<string, unknown>;
export class GoogleBusinessError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly uncertain = false,
  ) {
    super(message);
    this.name = "GoogleBusinessError";
  }
}
function invalid(): never {
  throw new GoogleBusinessError(502, "Google returned an unexpected response. Check the listing before retrying.");
}
function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Json;
}
function rows(value: unknown, limit = 20) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value.map((row) => object(row));
}
function string(value: unknown) {
  return typeof value === "string" ? value : undefined;
}
function resource(value: unknown, prefix: string, numeric = false): string {
  const name = string(value);
  if (!name?.startsWith(prefix)) invalid();
  const part = name.slice(prefix.length);
  if (!(numeric ? id : itemId).safeParse(part).success) invalid();
  return part;
}
function next(response: Json, current?: string) {
  const token = response.nextPageToken;
  if (token == null || token === "") return;
  if (typeof token !== "string" || !cursor.safeParse(token).success || token === current) invalid();
  return token;
}

const business = "https://mybusiness.googleapis.com/v4/";
const accounts = "https://mybusinessaccountmanagement.googleapis.com/v1/";
const information = "https://mybusinessbusinessinformation.googleapis.com/v1/";
const performance = "https://businessprofileperformance.googleapis.com/v1/";
const messages: Record<number, string> = {
  400: "Google rejected the request. Check the location, content and date range.",
  401: "Your Google authorization expired. Sign in again.",
  403: "Check Business Profile API approval, location verification and manager permissions.",
  404: "Google could not find this account, location, review or post.",
  409: "The Google resource changed. Reload it before continuing.",
  429: "Google's request limit was reached. Wait before trying again.",
};
function uncertain(): never {
  throw new GoogleBusinessError(502, "Google may have accepted the change. Check the listing before retrying.", true);
}

async function request(
  token: string,
  url: string,
  signal: AbortSignal | undefined,
  query?: URLSearchParams,
  write?: { method: "POST" | "PUT"; body: unknown },
): Promise<Json> {
  const timeout = AbortSignal.timeout(20_000);
  try {
    const response = await fetch(url + (query?.size ? "?" + query.toString() : ""), {
      method: write?.method ?? "GET",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        ...(write && { "Content-Type": "application/json" }),
      },
      ...(write && { body: JSON.stringify(write.body) }),
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      if (write && ![400, 401, 403, 404, 409, 413, 422, 429].includes(response.status)) uncertain();
      throw new GoogleBusinessError(
        response.status,
        messages[response.status] ?? "Google Business Profile is unavailable.",
      );
    }
    const value = object(await response.json());
    if (value.error) invalid();
    return value;
  } catch (error) {
    if (error instanceof GoogleBusinessError && (!write || error.status < 500)) throw error;
    if (write) uncertain();
    throw new GoogleBusinessError(503, "Could not reach Google Business Profile. Check your connection.");
  }
}

function review(row: Json, parent: string) {
  const reviewId = resource(row.name, parent + "/reviews/");
  if (row.reviewId !== reviewId || !timestamp.safeParse(row.updateTime).success) invalid();
  const author = row.reviewer === undefined ? {} : object(row.reviewer);
  const reply = row.reviewReply === undefined ? undefined : object(row.reviewReply);
  if (reply && (!timestamp.safeParse(reply.updateTime).success || typeof reply.comment !== "string")) invalid();
  const ratings: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
  const rating = String(row.starRating);
  if (!Object.hasOwn(ratings, rating)) invalid();
  return {
    reviewId,
    updatedAt: String(row.updateTime),
    stars: ratings[rating],
    comment: string(row.comment) ?? "",
    author: author.isAnonymous === true ? undefined : string(author.displayName),
    reply: reply ? { text: String(reply.comment), updatedAt: String(reply.updateTime) } : undefined,
  };
}
function localPost(row: Json, parent: string) {
  const postId = resource(row.name, parent + "/localPosts/");
  const url = string(row.searchUrl);
  return {
    postId,
    state: string(row.state),
    summary: string(row.summary),
    createdAt: string(row.createTime),
    scheduledTime: string(row.scheduledTime),
    url: url && /^https:\/\/(?:[a-z0-9-]+\.)*google\.com\//iu.test(url) ? url : undefined,
  };
}
function performanceQuery(start: string, end: string) {
  const difference = Date.parse(end) - Date.parse(start);
  if (difference < 0 || difference >= 31 * 86_400_000 || Date.parse(end) > Date.now())
    throw new GoogleBusinessError(400, "Choose up to 31 consecutive days through today.");
  const params = new URLSearchParams();
  for (const metric of GOOGLE_BUSINESS_METRICS) params.append("dailyMetrics", metric);
  for (const [key, date] of [
    ["start_date", start],
    ["end_date", end],
  ]) {
    const [year, month, day] = date.split("-").map(Number);
    for (const [field, n] of Object.entries({ year, month, day }))
      params.set("dailyRange." + key + "." + field, String(n));
  }
  return params;
}
function performanceSeries(response: Json, start: string, end: string) {
  return rows(response.multiDailyMetricTimeSeries).flatMap((group) =>
    rows(group.dailyMetricTimeSeries).map((series) => {
      const metric = GOOGLE_BUSINESS_METRICS.find((name) => name === series.dailyMetric);
      if (!metric) invalid();
      const values = rows(object(series.timeSeries).datedValues, 31).map((point) => {
        const date = object(point.date);
        const day = [date.year, String(date.month).padStart(2, "0"), String(date.day).padStart(2, "0")].join("-");
        if (!z.iso.date().safeParse(day).success || day < start || day > end) invalid();
        // DatedValue omits value when it is zero. Keep absent days absent.
        const count = point.value ?? "0";
        if (!/^\d+$/u.test(String(count)) || !Number.isSafeInteger(Number(count))) invalid();
        return { day, count: Number(count) };
      });
      return { metric, values };
    }),
  );
}

/** Execute one authorized action. Access tokens are never returned or included in errors. */
export async function googleBusiness(accessToken: string, requestData: GoogleBusinessRequest, signal?: AbortSignal) {
  if (typeof accessToken !== "string" || !/^[\u0021-\u007E]{1,4096}$/u.test(accessToken))
    throw new GoogleBusinessError(401, "Supply a current Business Profile OAuth access token.");
  const parsed = googleBusinessRequestSchema.safeParse(requestData);
  if (!parsed.success)
    throw new GoogleBusinessError(400, "Check the Google Business Profile fields and explicit approval.");
  const input = parsed.data;
  const pageQuery = new URLSearchParams({ pageSize: "20" });
  if ("cursor" in input && input.cursor) pageQuery.set("pageToken", input.cursor);
  if (input.action === "accounts") {
    if (input.parentAccountId) pageQuery.set("parentAccount", "accounts/" + input.parentAccountId);
    const data = await request(accessToken, accounts + "accounts", signal, pageQuery);
    return {
      action: input.action,
      accounts: rows(data.accounts).map((row) => ({
        accountId: resource(row.name, "accounts/", true),
        title: string(row.accountName),
        type: string(row.type),
      })),
      nextCursor: next(data, input.cursor),
    };
  }
  if (input.action === "locations") {
    pageQuery.set("readMask", "name,title,storeCode");
    const data = await request(
      accessToken,
      information + "accounts/" + input.accountId + "/locations",
      signal,
      pageQuery,
    );
    return {
      action: input.action,
      locations: rows(data.locations).map((row) => ({
        locationId: resource(row.name, "locations/", true),
        title: string(row.title),
        storeCode: string(row.storeCode),
      })),
      nextCursor: next(data, input.cursor),
    };
  }
  const parent = "accounts/" + input.accountId + "/locations/" + input.locationId;
  if (input.action === "performance") {
    const query = performanceQuery(input.start, input.end);
    const data = await request(
      accessToken,
      performance + "locations/" + input.locationId + ":fetchMultiDailyMetricsTimeSeries",
      signal,
      query,
    );
    return { action: input.action, series: performanceSeries(data, input.start, input.end) };
  }
  if (input.action === "posts") {
    const data = await request(accessToken, business + parent + "/localPosts", signal, pageQuery);
    return {
      action: input.action,
      posts: rows(data.localPosts).map((row) => localPost(row, parent)),
      nextCursor: next(data, input.cursor),
    };
  }
  if (input.action === "publish") {
    const { summary, photoUrl, scheduledTime, languageCode, callToAction } = input.update;
    if (scheduledTime && Date.parse(scheduledTime) <= Date.now())
      throw new GoogleBusinessError(400, "Choose a future time to schedule this update.");
    const data = await request(accessToken, business + parent + "/localPosts", signal, undefined, {
      method: "POST",
      body: {
        languageCode: languageCode ?? "en",
        topicType: "STANDARD",
        summary,
        scheduledTime,
        callToAction,
        ...(photoUrl && { media: [{ mediaFormat: "PHOTO", sourceUrl: photoUrl }] }),
      },
    });
    try {
      return { action: input.action, post: localPost(data, parent) };
    } catch {
      uncertain();
    }
  }
  if (input.action === "reviews") {
    const data = await request(accessToken, business + parent + "/reviews", signal, pageQuery);
    return {
      action: input.action,
      reviews: rows(data.reviews).map((row) => review(row, parent)),
      averageRating: typeof data.averageRating === "number" ? data.averageRating : undefined,
      totalReviewCount: typeof data.totalReviewCount === "number" ? data.totalReviewCount : undefined,
      nextCursor: next(data, input.cursor),
    };
  }
  const path = business + parent + "/reviews/" + input.reviewId;
  // updateReply is an upsert. Check both versions before replacing a public
  // owner response. Google has no atomic If-Match precondition on this method.
  const current = review(await request(accessToken, path, signal), parent);
  if (
    current.reviewId !== input.reviewId ||
    current.updatedAt !== input.expectedReviewTime ||
    current.reply?.updatedAt !== input.expectedReplyTime
  )
    throw new GoogleBusinessError(409, "The review or owner reply changed. Refresh and check it before replying.");
  const reply = await request(accessToken, path + "/reply", signal, undefined, {
    method: "PUT",
    body: { comment: input.text },
  });
  if (typeof reply.comment !== "string" || !timestamp.safeParse(reply.updateTime).success) uncertain();
  return { action: input.action, reply: { text: reply.comment, updatedAt: String(reply.updateTime) } };
}
export type GoogleBusinessResult = Awaited<ReturnType<typeof googleBusiness>>;

// A hosted handoff can prefill a user's own draft. It cannot specify a Google
// destination, authorize a change, carry a review or accept credentials.
export const googleBusinessHandoffSchema = z
  .strictObject({
    action: z.enum(["publish", "posts", "performance", "reviews"]),
    update: googleBusinessUpdateSchema.optional(),
  })
  .refine((value) => !value.update || value.action === "publish");
export type GoogleBusinessHandoff = z.infer<typeof googleBusinessHandoffSchema>;
