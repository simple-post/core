import { changeComment, instagramProfile } from "@/lib/social/meta-graph";

describe("Meta comment changes", () => {
  const original = global.fetch;
  const request = jest.fn();
  beforeEach(() => {
    request.mockReset();
    global.fetch = request;
  });
  afterEach(() => {
    global.fetch = original;
  });
  it.each([
    ["instagram", "graph.instagram.com"],
    ["instagram-page", "graph.facebook.com"],
  ] as const)("uses the correct host and preserves visibility semantics for %s", async (login, host) => {
    for (const action of ["hide", "restore", "delete"] as const) {
      request.mockResolvedValueOnce(Response.json({ success: true }));
      await changeComment(login, "fixture", "123", action);
      const [url, options] = request.mock.calls.at(-1)!;
      expect(url).toBe("https://" + host + "/v25.0/123");
      expect(options.method).toBe(action === "delete" ? "DELETE" : "POST");
      expect(options.body?.toString()).toBe(action === "delete" ? undefined : "hide=" + String(action === "hide"));
      expect(options.redirect).toBe("error");
    }
  });
  it("publishes on a Page post and edits or deletes the returned comment", async () => {
    request
      .mockResolvedValueOnce(Response.json({ id: "12_34" }))
      .mockResolvedValueOnce(Response.json(true))
      .mockResolvedValueOnce(Response.json({ success: true }));
    const id = await changeComment("facebook", "fixture", "12_30", "create", "a & b");
    expect(request.mock.calls[0][0]).toMatch(/12_30\/comments$/u);
    expect(request.mock.calls[0][1].body.get("message")).toBe("a & b");
    await changeComment("facebook", "fixture", id, "edit", "new");
    await changeComment("facebook", "fixture", id, "delete");
    expect(request.mock.calls[1][0]).toMatch(/12_34$/u);
    expect(request.mock.calls[2][1].method).toBe("DELETE");
  });
  it("refuses a path or unsupported platform operation before network I/O", async () => {
    await expect(changeComment("instagram", "fixture", "../me", "delete")).rejects.toThrow();
    await expect(changeComment("instagram", "fixture", "123", "edit", "text")).rejects.toThrow();
    await expect(changeComment("facebook", "fixture", "123", "hide")).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("does not mistake malformed receipts or provider errors for success", async () => {
    request
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ error: { code: 190 } }, { status: 400 }));
    await expect(changeComment("facebook", "fixture", "12_30", "create", "Hi")).rejects.toThrow("Unconfirmed");
    await expect(changeComment("instagram", "fixture", "123", "hide")).rejects.toThrow("reconnect");
  });
});

it("limits public profile discovery to the requested account and strips provider paging data", async () => {
  const data = {
    username: "studio",
    followers_count: 7,
    media: { data: [{ like_count: 0, permalink: "https://www.instagram.com/p/ABC/" }] },
  };
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockImplementation(async () =>
      Response.json({ business_discovery: { ...data, media: { ...data.media, paging: { next: "private" } } } }),
    );
  try {
    await expect(instagramProfile("123", "fixture", "studio){bad}")).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(instagramProfile("123", "fixture", "studio")).resolves.toEqual(data);
    await expect(instagramProfile("123", "fixture", "other")).rejects.toThrow();
  } finally {
    fetcher.mockRestore();
  }
});
