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
