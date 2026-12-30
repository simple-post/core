import { searchInstagramTags } from "@/lib/accounts/instagram-search";

afterEach(() => jest.restoreAllMocks());
it.each([{ data: [{ id: "12" }] }, [{ catalog_id: "12" }]])(
  "searches the connected catalogs and preserves numeric IDs as strings (%j)",
  async (catalogs) => {
    const fetcher = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(Response.json({ available_catalogs: catalogs }))
      .mockResolvedValueOnce(Response.json({ data: [{ product_id: "17841400000000001", product_name: "Red tote" }] }));
    await expect(searchInstagramTags("123", "access", "product", "red tote")).resolves.toEqual([
      { id: "17841400000000001", label: "Red tote" },
    ]);
    const [url, options] = fetcher.mock.calls[1];
    expect(String(url)).toContain("/123/catalog_product_search?catalog_id=12&q=red+tote");
    expect(options?.headers).toEqual({ Authorization: "Bearer access" });
  },
);
it("only suggests pages with coordinates and resolves exact partner handles", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      Response.json({
        data: [
          { id: "1", name: "Unlocated" },
          { id: "2", name: "Store", location: { latitude: 0, longitude: 10 } },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json({ business_discovery: { id: "3", username: "brand" } }));
  await expect(searchInstagramTags("123", "access", "location", "store")).resolves.toEqual([
    { id: "2", label: "Store" },
  ]);
  await expect(searchInstagramTags("123", "access", "partner", "@brand")).resolves.toEqual([
    { id: "3", label: "@brand" },
  ]);
  await expect(searchInstagramTags("123", "access", "partner", "brand){other}")).resolves.toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("lists catalogs and only searches a selection returned for the connected profile", async () => {
  const available_catalogs = [
    { catalog_id: "12", catalog_name: "Prints" },
    { id: "34", name: "Cards" },
  ];
  const fetcher = jest.spyOn(global, "fetch").mockImplementation(async () => Response.json({ available_catalogs }));
  await expect(searchInstagramTags("123", "access", "catalog", "")).resolves.toEqual([
    { id: "12", label: "Prints" },
    { id: "34", label: "Cards" },
  ]);
  await expect(searchInstagramTags("123", "access", "product", "spiral", "999")).resolves.toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await searchInstagramTags("123", "access", "product", "spiral", "34");
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(String(fetcher.mock.calls[3][0])).toContain("/123/catalog_product_search?catalog_id=34&q=spiral");
});

it("preserves native numeric catalog and product IDs and labels permission failures separately", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(new Response('{"available_catalogs":[{"catalog_id":17900000000000001}]}'))
    .mockResolvedValueOnce(new Response('{"data":[{"product_id":17900000000000003,"product_name":"Print"}]}'))
    .mockResolvedValueOnce(Response.json({ error: { code: 200 } }, { status: 400 }));
  await expect(searchInstagramTags("123", "access", "product", "print")).resolves.toEqual([
    { id: "17900000000000003", label: "Print" },
  ]);
  expect(String(fetcher.mock.calls[1][0])).toContain("catalog_id=17900000000000001");
  await expect(searchInstagramTags("123", "access", "catalog", "")).rejects.toThrow("needs permission");
});

it("handles an omitted catalog field on a valid profile without hiding malformed responses", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ id: "123" }))
    .mockResolvedValueOnce(Response.json({ id: "456" }))
    .mockResolvedValueOnce(Response.json({ id: "123", available_catalogs: {} }));
  await expect(searchInstagramTags("123", "access", "catalog", "")).resolves.toEqual([]);
  await expect(searchInstagramTags("123", "access", "product", "x")).rejects.toThrow("unavailable");
  await expect(searchInstagramTags("123", "access", "product", "x")).rejects.toThrow("unavailable");
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("reads Page inventory independently and ignores client-supplied catalog IDs", async () => {
  const fetcher = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({ data: [{ id: "24", name: "Studio" }] }))
    .mockResolvedValueOnce(
      Response.json({ data: [{ id: "52", name: "Poster", availability: "out of stock", retailer_id: "SP" }] }),
    );
  await expect(searchInstagramTags("123", "access", "inventory", "", "666")).resolves.toEqual([
    { id: "52", label: "Studio · Poster · SP · out of stock" },
  ]);
  expect(String(fetcher.mock.calls[0][0])).toContain("/me/product_catalogs?");
  expect(String(fetcher.mock.calls[1][0])).toContain("/24/products?");
});
