import {
  googleBusiness,
  googleBusinessHandoffSchema,
  GOOGLE_BUSINESS_METRICS,
  type GoogleBusinessRequest,
} from "../src/googlebusiness";

const token = "fixture-access-token";
const location = { accountId: "1234567890123456789", locationId: "2345678901234567890" };
const parent = "accounts/" + location.accountId + "/locations/" + location.locationId;
const root = "https://mybusiness.googleapis.com/v4/" + parent;
const time = "2025-03-01T10:00:00.123456789Z";
const row = {
  name: parent + "/reviews/user-1",
  reviewId: "user-1",
  updateTime: time,
  comment: "Great!",
  reviewer: { displayName: "User" },
  starRating: "FIVE",
};
const read = { action: "reviews" as const, ...location };
const reply = {
  action: "reply" as const,
  ...location,
  reviewId: "user-1",
  text: "Thank you!",
  expectedReviewTime: time,
  confirmed: true as const,
};
const publish = {
  action: "publish" as const,
  ...location,
  confirmed: true as const,
  update: {
    summary: "Winter menu",
    languageCode: "de",
    photoUrl: "https://cdn.example.org/menu.jpg",
    scheduledTime: "2099-12-01T18:00:00Z",
    callToAction: { actionType: "BOOK" as const, url: "https://example.org/book" },
  },
};
let fetchMock: jest.SpiedFunction<typeof fetch>;
const respond = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
beforeEach(() => {
  fetchMock = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error(token));
});
afterEach(() => jest.restoreAllMocks());

it("discovers an operator's accounts and locations on the dedicated APIs and round-trips cursors", async () => {
  respond({ accounts: [{ name: "accounts/" + location.accountId, accountName: "Business" }], nextPageToken: "a+b/=" });
  await expect(googleBusiness(token, { action: "accounts" })).resolves.toMatchObject({
    accounts: [{ accountId: location.accountId, title: "Business" }],
    nextCursor: "a+b/=",
  });
  respond({ locations: [{ name: "locations/" + location.locationId, title: "Location", storeCode: "A1" }] });
  const result = await googleBusiness(token, { action: "locations", accountId: location.accountId, cursor: "a+b/=" });
  expect(result).toMatchObject({
    locations: [{ locationId: location.locationId, title: "Location", storeCode: "A1" }],
  });
  expect(fetchMock.mock.calls[0][0]).toBe("https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20");
  const url = new URL(String(fetchMock.mock.calls[1][0]));
  expect(url.origin + url.pathname).toBe(
    "https://mybusinessbusinessinformation.googleapis.com/v1/accounts/" + location.accountId + "/locations",
  );
  expect(url.searchParams.get("readMask")).toBe("name,title,storeCode");
  expect(url.searchParams.get("pageToken")).toBe("a+b/=");
});
it("performs a single explicitly authorized native scheduled update with photo and CTA", async () => {
  respond({ name: parent + "/localPosts/88", state: "SCHEDULED", scheduledTime: publish.update.scheduledTime });
  const result = await googleBusiness(token, publish);
  expect(result).toMatchObject({
    action: "publish",
    post: { postId: "88", state: "SCHEDULED", scheduledTime: publish.update.scheduledTime },
  });
  const [url, request] = fetchMock.mock.calls[0];
  expect(url).toBe(root + "/localPosts");
  expect(request).toMatchObject({
    method: "POST",
    cache: "no-store",
    redirect: "error",
    credentials: "omit",
    headers: { Authorization: "Bearer " + token },
  });
  expect(JSON.parse(String(request?.body))).toStrictEqual({
    summary: "Winter menu",
    languageCode: "de",
    topicType: "STANDARD",
    scheduledTime: publish.update.scheduledTime,
    callToAction: publish.update.callToAction,
    media: [{ mediaFormat: "PHOTO", sourceUrl: publish.update.photoUrl }],
  });
  expect(JSON.stringify(result)).not.toContain(token);
});
it("shows post states and never calls discontinued post insights", async () => {
  respond({
    localPosts: [{ name: parent + "/localPosts/98", state: "REJECTED", searchUrl: "https://unrelated.example" }],
  });
  const result = await googleBusiness(token, { action: "posts", ...location });
  expect(result).toMatchObject({ posts: [{ postId: "98", state: "REJECTED", url: undefined }] });
  expect(fetchMock.mock.calls[0][0]).toBe(root + "/localPosts?pageSize=20");
});
it("reports each day's location metrics, decoding omitted zero without synthesizing absent dates", async () => {
  respond({
    multiDailyMetricTimeSeries: [
      {
        dailyMetricTimeSeries: [
          {
            dailyMetric: "WEBSITE_CLICKS",
            timeSeries: {
              datedValues: [
                { date: { year: 2025, month: 3, day: 1 }, value: "123" },
                { date: { year: 2025, month: 3, day: 2 } },
              ],
            },
          },
        ],
      },
    ],
  });
  const result = await googleBusiness(token, {
    action: "performance",
    ...location,
    start: "2025-03-01",
    end: "2025-03-03",
  });
  expect(result).toEqual({
    action: "performance",
    series: [
      {
        metric: "WEBSITE_CLICKS",
        values: [
          { day: "2025-03-01", count: 123 },
          { day: "2025-03-02", count: 0 },
        ],
      },
    ],
  });
  const url = new URL(String(fetchMock.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe(
    "https://businessprofileperformance.googleapis.com/v1/locations/" +
      location.locationId +
      ":fetchMultiDailyMetricsTimeSeries",
  );
  expect(url.searchParams.getAll("dailyMetrics")).toEqual(GOOGLE_BUSINESS_METRICS);
  expect(url.searchParams.get("dailyRange.start_date.day")).toBe("1");
  expect(url.searchParams.get("dailyRange.end_date.day")).toBe("3");
});
it("reads reviews and performs a fresh version check before replying", async () => {
  respond({ reviews: [row], totalReviewCount: 1, averageRating: 5 });
  expect(await googleBusiness(token, read)).toMatchObject({
    averageRating: 5,
    totalReviewCount: 1,
    reviews: [{ reviewId: "user-1", stars: 5, updatedAt: time, author: "User" }],
  });
  respond(row);
  respond({ comment: reply.text, updateTime: time });
  expect(await googleBusiness(token, reply)).toMatchObject({ action: "reply", reply: { text: reply.text } });
  expect(fetchMock.mock.calls[1][0]).toBe(root + "/reviews/user-1");
  expect(fetchMock.mock.calls[2]).toMatchObject([
    root + "/reviews/user-1/reply",
    { method: "PUT", body: JSON.stringify({ comment: reply.text }) },
  ]);
});
it("refuses a stale review, an unapproved overwrite, or the wrong location", async () => {
  respond({ ...row, updateTime: "2025-12-01T14:00:00Z" });
  await expect(googleBusiness(token, reply)).rejects.toMatchObject({ status: 409 });
  const answered = { ...row, reviewReply: { comment: "Previous reply", updateTime: time } };
  respond(answered);
  await expect(googleBusiness(token, reply)).rejects.toMatchObject({ status: 409 });
  respond({ ...row, name: "accounts/1/locations/2/reviews/user-1" });
  await expect(googleBusiness(token, reply)).rejects.toMatchObject({ status: 502 });
  expect(fetchMock.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
  respond(answered);
  respond({ comment: reply.text, updateTime: time });
  await expect(googleBusiness(token, { ...reply, expectedReplyTime: time })).resolves.toMatchObject({
    action: "reply",
  });
});
it.each([
  { ...publish, confirmed: false },
  { ...publish, update: { ...publish.update, photoUrl: "https://example.org/image?sig=temporary" } },
  { ...publish, update: { ...publish.update, photoUrl: "https://127.0.0.1/pic.jpg" } },
  { ...publish, update: { ...publish.update, scheduledTime: "2001-01-01T00:00:00Z" } },
  { ...publish, update: { ...publish.update, callToAction: { actionType: "CALL", url: "https://example.org" } } },
  { ...reply, text: "😄".repeat(1025) },
  { ...reply, reviewId: "../x" },
  { ...read, locationId: "../../x" },
  { action: "performance", ...location, start: "2024-01-01", end: "2024-02-01" },
])("rejects invalid action %# before sending any credential", async (input) => {
  await expect(googleBusiness(token, input as GoogleBusinessRequest)).rejects.toMatchObject({ status: 400 });
  expect(fetchMock).not.toHaveBeenCalled();
});
it("does not automatically repeat writes or expose errors and response bodies", async () => {
  await expect(googleBusiness(token, publish)).rejects.toMatchObject({ uncertain: true });
  respond({ error: token }, 403);
  await expect(googleBusiness(token, publish)).rejects.toMatchObject({
    status: 403,
    uncertain: false,
    message: expect.not.stringContaining(token),
  });
  respond({ name: "accounts/3/locations/4/localPosts/8" });
  await expect(googleBusiness(token, publish)).rejects.toMatchObject({ uncertain: true });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
it("prevents hosted automation, provider credential relay and review text import", () => {
  for (const bad of [
    publish,
    read,
    reply,
    { action: "reviews", update: publish.update },
    { action: "performance", token },
  ])
    expect(googleBusinessHandoffSchema.safeParse(bad).success).toBe(false);
  expect(googleBusinessHandoffSchema.safeParse({ action: "publish", update: publish.update }).success).toBe(true);
});
