import { googleBusiness } from "@simple-post/sdk/googlebusiness";
import express from "express";

import { createAuthMiddleware } from "../src/middleware/auth.js";
import { createServerOpenApiDocument } from "../src/openapi/document.js";
import googleRouter from "../src/routes/googlebusiness.js";

import type { AddressInfo } from "node:net";

jest.mock("@simple-post/sdk/googlebusiness", () => ({
  ...jest.requireActual("@simple-post/sdk/googlebusiness"),
  googleBusiness: jest.fn(),
}));

it("requires an authenticated private operator, explicit opt-in and a pinned Google location", async () => {
  const app = express();
  app.use(express.json(), createAuthMiddleware("test-server-key"), googleRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const target = { action: "reviews", accountId: "123", locationId: "456" };
  const send = (input: object, apiKey = "test-server-key") =>
    fetch("http://127.0.0.1:" + port + "/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(input),
    });
  const env = process.env;
  try {
    process.env = {
      ...env,
      GOOGLE_BUSINESS_OPERATOR_API: "false",
      GOOGLE_BUSINESS_ACCESS_TOKEN: "test-access",
      GOOGLE_BUSINESS_ACCOUNT_ID: "123",
      GOOGLE_BUSINESS_LOCATION_ID: "456",
    };
    await expect(send(target)).resolves.toMatchObject({ status: 403 });
    process.env.GOOGLE_BUSINESS_OPERATOR_API = "true";
    await expect(send(target, "wrong")).resolves.toMatchObject({ status: 401 });
    await expect(send({ ...target, locationId: "789" })).resolves.toMatchObject({ status: 403 });
    await expect(send({ ...target, accessToken: "other" })).resolves.toMatchObject({ status: 400 });
    await expect(send({ ...target, action: "publish", update: { summary: "Hello" } })).resolves.toMatchObject({
      status: 400,
    });
    expect(googleBusiness).not.toHaveBeenCalled();
    jest.mocked(googleBusiness).mockResolvedValueOnce({
      action: "reviews",
      reviews: [],
      nextCursor: undefined,
      averageRating: undefined,
      totalReviewCount: 0,
    });
    const result = await send(target);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await result.json()).toEqual({ action: "reviews", reviews: [], totalReviewCount: 0 });
    expect(googleBusiness).toHaveBeenCalledWith("test-access", target);
  } finally {
    process.env = env;
    server.close();
  }
});
it("documents the operator route", () => {
  expect(createServerOpenApiDocument().paths?.["/api/v1/googlebusiness"]?.post).toBeDefined();
});
