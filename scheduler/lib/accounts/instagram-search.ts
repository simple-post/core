export type InstagramSearchKind = "location" | "partner" | "product";
type GraphItem = {
  id?: string;
  product_id?: string;
  catalog_id?: string;
  catalog_name?: string;
  name?: string;
  product_name?: string;
  username?: string;
  location?: { city?: string; latitude?: number; longitude?: number };
};
type GraphResult = {
  data?: GraphItem[];
  business_discovery?: GraphItem;
  available_catalogs?: GraphItem[] | { data?: GraphItem[] };
};
export async function searchInstagramTags(
  igId: string,
  token: string,
  kind: InstagramSearchKind | "catalog",
  query: string,
  catalogId?: string,
) {
  if (!/^\d+$/.test(igId)) throw new Error("Missing Instagram profile ID");
  const signal = AbortSignal.timeout(8000);
  async function read(path: string, params: Record<string, string>): Promise<GraphResult> {
    const url = new URL("https://graph.facebook.com/v25.0/" + path);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new Error("Instagram lookup unavailable");
    return response.json();
  }
  let items: GraphItem[];
  if (kind === "partner") {
    const username = query.replace(/^@/, "");
    if (!/^[a-zA-Z0-9._]{1,30}$/.test(username)) return [];
    const { business_discovery: profile } = await read(igId, {
      fields: "business_discovery.username(" + username + "){id,username,name}",
    });
    items = profile ? [profile] : [];
  } else if (kind === "location") {
    const pages = await read("pages/search", { q: query, fields: "id,name,location", limit: "25" });
    items = (pages.data ?? []).filter((p) => p.location?.latitude != null && p.location.longitude != null);
  } else {
    const { available_catalogs: available } = await read(igId, { fields: "available_catalogs" });
    if (!available) throw new Error("Instagram catalog access unavailable");
    const catalogs = Array.isArray(available) ? available : (available?.data ?? []);
    const availableCatalogs = catalogs.flatMap((catalog) => {
      const id = catalog.catalog_id ?? catalog.id;
      if (typeof id !== "string" || !/^\d+$/.test(id)) return [];
      return [{ id, label: catalog.catalog_name || catalog.name || id }];
    });
    if (kind === "catalog") return availableCatalogs;
    // The browser can only narrow the list returned by Instagram for this profile.
    const results = await Promise.all(
      availableCatalogs
        .map((catalog) => catalog.id)
        .filter((id) => !catalogId || catalogId === id)
        .slice(0, 5)
        .map((id) => read(igId + "/catalog_product_search", { catalog_id: id, q: query, limit: "10" })),
    );
    items = results.flatMap((page) => page.data ?? []);
  }
  return items
    .flatMap((item) => {
      const id = item.product_id ?? item.id;
      const label = item.username
        ? "@" + item.username
        : [item.product_name ?? item.name, item.location?.city].filter(Boolean).join(", ");
      return typeof id === "string" && /^\d+$/.test(id) && label ? [{ id, label }] : [];
    })
    .slice(0, 15);
}
