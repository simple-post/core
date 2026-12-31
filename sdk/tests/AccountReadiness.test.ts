import axios from "axios";

import { checkAccountReadiness, readinessFailure } from "../src/utils/account-readiness";

jest.mock("axios");
const get = jest.mocked(axios.get);
beforeEach(() => jest.resetAllMocks());
it("uses the returned Instagram quota instead of a hardcoded daily limit", async () => {
  get.mockResolvedValueOnce({ data: { data: [{ quota_usage: 42, config: { quota_total: 42 } }] } });
  const issues = await checkAccountReadiness(
    "instagram",
    {},
    { instagram: { credentials: { accessToken: "secret", businessAccountId: "123" } } },
  );
  expect(issues).toContainEqual(
    expect.objectContaining({ code: "publishing_quota_exhausted", actual: 42, limit: 42, severity: "error" }),
  );
  expect(get.mock.calls[0][0]).toContain("/123/content_publishing_limit");
  expect(axios.post).not.toHaveBeenCalled();
});
it("does not declare an unknown quota valid", async () => {
  get.mockResolvedValueOnce({ data: { data: [] } });
  expect(
    await checkAccountReadiness("threads", {}, { threads: { credentials: { accessToken: "secret", userId: "123" } } }),
  ).toContainEqual(expect.objectContaining({ code: "account_readiness_unverified", severity: "warning" }));
});
it("checks X video entitlement above the default account duration", async () => {
  get.mockResolvedValueOnce({ data: { data: { subscription_type: "None" } } });
  expect(
    await checkAccountReadiness(
      "x",
      { media: [{ type: "video", path: "video.mp4", durationSec: 1201 }] },
      { x: { credentials: { accessToken: "secret" } } },
    ),
  ).toContainEqual(expect.objectContaining({ code: "x_premium_required", severity: "error" }));
});
it("blocks Telegram channel posting without bot administrator permission", async () => {
  get.mockResolvedValueOnce({ data: { ok: true, result: { id: 1 } } });
  get.mockResolvedValueOnce({ data: { ok: true, result: { type: "channel" } } });
  get.mockResolvedValueOnce({ data: { ok: true, result: { status: "member" } } });
  expect(
    await checkAccountReadiness(
      "telegram",
      { text: "Hello" },
      { telegram: { chatId: "-100", credentials: { botToken: "secret" } } },
    ),
  ).toContainEqual(expect.objectContaining({ severity: "error", code: "account_ineligible" }));
  expect(axios.post).not.toHaveBeenCalled();
});
it("distinguishes definitive token failures from optional scope failures without leaking request data", () => {
  const error = {
    response: { status: 403 },
    config: { headers: { Authorization: "Bearer secret" } },
    message: "https://api.telegram.org/botsecret/getMe",
  };
  expect(readinessFailure("telegram", error).severity).toBe("warning");
  expect(JSON.stringify(readinessFailure("telegram", error))).not.toContain("secret");
  expect(readinessFailure("instagram", { response: { status: 400, data: { error: { code: 190 } } } })).toMatchObject({
    severity: "error",
    code: "account_unauthorized",
  });
});

describe("Facebook Page preflight", () => {
  const check = () =>
    checkAccountReadiness("facebook", {}, { facebook: { credentials: { pageId: "123", pageAccessToken: "secret" } } });

  it("reads can_post on the publishing Page using its Page token", async () => {
    get.mockResolvedValueOnce({ data: { id: "123", can_post: true } });
    expect(await check()).toEqual([]);
    expect(get).toHaveBeenCalledWith(
      "https://graph.facebook.com/v25.0/123",
      expect.objectContaining({ headers: { Authorization: "Bearer secret" }, params: { fields: "id,can_post" } }),
    );
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("blocks an explicit denial from the selected Page", async () => {
    get.mockResolvedValueOnce({ data: { id: "123", can_post: false } });
    expect(await check()).toContainEqual(expect.objectContaining({ severity: "error", code: "account_ineligible" }));
  });

  it.each([{ id: "123" }, { id: "123", can_post: "false" }, { id: "456", can_post: true }, { can_post: false }])(
    "warns when the Page cannot be verified (%j)",
    async (data) => {
      get.mockResolvedValueOnce({ data });
      expect(await check()).toContainEqual(
        expect.objectContaining({ severity: "warning", code: "account_readiness_unverified" }),
      );
    },
  );
});

describe("Threads reply preflight", () => {
  const check = () =>
    checkAccountReadiness(
      "threads",
      {},
      {
        threads: { replyToId: "123", credentials: { accessToken: "secret", userId: "456" } },
      },
    );

  it.each([400, 403, 404, 500, undefined])("blocks a failed target check (%s)", async (status) => {
    get.mockRejectedValueOnce(status ? { response: { status } } : new Error("timeout"));
    expect(await check()).toContainEqual(
      expect.objectContaining({ severity: "error", code: "reply_target_unavailable" }),
    );
    expect(get.mock.calls[0][0]).toBe("https://graph.threads.net/v1.0/123");
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("blocks mismatched IDs", async () => {
    get.mockResolvedValueOnce({ data: { id: "456" } });
    expect(await check()).toContainEqual(
      expect.objectContaining({ severity: "error", code: "reply_target_unverified" }),
    );
  });

  it("checks quota after matching the requested ID", async () => {
    get
      .mockResolvedValueOnce({ data: { id: "123" } })
      .mockResolvedValueOnce({ data: { data: [{ quota_usage: 1, config: { quota_total: 50 } }] } });
    expect(await check()).toEqual([]);
  });
});
