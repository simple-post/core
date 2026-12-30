import { authLogger } from "@/lib/logger";

export class InstagramSearchPermissionError extends Error {}

export type InstagramSearchKind = "location" | "partner" | "product";
type GraphItem = {
  id?: string;
  product_id?: string;
  catalog_id?: string;
  catalog_name?: string;
  name?: string;
  product_name?: string;
  availability?: string;
  retailer_id?: string;
  username?: string;
  location?: { city?: string; latitude?: number; longitude?: number };
};
type GraphResult = {
  id?: string;
  data?: GraphItem[];
  business_discovery?: GraphItem;
  available_catalogs?: GraphItem[] | { data?: GraphItem[] };
};
export async function searchInstagramTags(
  igId: string,
  token: string,
  kind: InstagramSearchKind | "catalog" | "inventory",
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
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      authLogger.warn(
        { kind, status: response.status, code: typeof body?.error?.code === "number" ? body.error.code : undefined },
        "Instagram lookup refused by Graph.",
      );
      if (response.status === 401 || response.status === 403 || [10, 190, 200].includes(body?.error?.code))
        throw new InstagramSearchPermissionError("Instagram lookup needs permission");
      throw new Error("Instagram lookup unavailable");
    }
    return JSON.parse(await response.text(), (key, value: unknown, context?: { source?: string }) => {
      if (!["id", "catalog_id", "product_id", "retailer_id"].includes(key) || typeof value !== "number") return value;
      const digits = context?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined);
      if (!digits || !/^\d+$/u.test(digits)) throw new Error("Invalid catalog ID");
      return digits;
    });
  }
  let items: GraphItem[];
  if (kind === "inventory") {
    // The Page token is scoped to the Page selected at Facebook Login. Inventory
    // and Instagram eligibility are independent. Never create tags from this list.
    const page = await read("me/product_catalogs", { fields: "id,name", limit: "5" });
    if (!Array.isArray(page.data)) throw new Error("Missing Page catalogs");
    const rows = await Promise.all(
      page.data
        .filter((c) => c.id && /^\d{1,40}$/u.test(c.id))
        .slice(0, 5)
        .map(async (c) => {
          const products = await read(c.id + "/products", { fields: "id,name,retailer_id,availability", limit: "25" });
          if (!Array.isArray(products.data)) throw new Error("Missing catalog products");
          return products.data.flatMap((product) =>
            typeof product.id === "string" && /^\d+$/u.test(product.id) && product.name
              ? [
                  {
                    id: product.id,
                    label: [c.name || c.id, product.name, product.retailer_id, product.availability]
                      .filter(Boolean)
                      .join(" · "),
                  },
                ]
              : [],
          );
        }),
    );
    return rows.flat();
  }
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
    const profile = await read(igId, { fields: "id,available_catalogs" });
    const available = profile.available_catalogs;
    // Graph can omit the field when the selected account has no eligible shop.
    // Accept that case only for a valid response identifying the requested profile.
    if (available == null && profile.id === igId) {
      authLogger.info(
        { kind, hasField: Object.hasOwn(profile, "available_catalogs") },
        "No Instagram catalogs returned for this profile.",
      );
      return [];
    }
    const catalogs = Array.isArray(available) ? available : available?.data;
    if (!Array.isArray(catalogs)) throw new Error("Instagram catalog access unavailable");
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
