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
  business?: { id?: string };
  instagram_business_account?: { id?: string };
};
// Only used to explain an empty list. A missing or denied field does not
// establish ineligibility, and a positive flag cannot authorize a product.
export async function instagramTaggingUnavailable(igId: string, token: string): Promise<boolean> {
  if (!/^\d+$/u.test(igId)) return false;
  try {
    const response = await fetch(
      "https://graph.facebook.com/v25.0/" + igId + "?fields=id,shopping_product_tag_eligibility",
      {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      },
    );
    if (!response.ok) return false;
    const profile = await response.json();
    return profile?.id === igId && profile.shopping_product_tag_eligibility === false;
  } catch {
    return false;
  }
}

export async function searchInstagramTags(
  igId: string,
  token: string,
  kind: InstagramSearchKind | "catalog" | "inventory",
  query: string,
  catalogId?: string,
  inventory?: { pageId: string; businessId?: string },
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
        {
          kind,
          edge: path.split("/")[1] ?? "profile",
          status: response.status,
          subcode: typeof body?.error?.error_subcode === "number" ? body.error.error_subcode : undefined,
          code: typeof body?.error?.code === "number" ? body.error.code : undefined,
        },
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
    if (!inventory || !/^\d+$/u.test(inventory.pageId)) throw new InstagramSearchPermissionError();
    const { pageId, businessId } = inventory;
    // Confirm the same Page still links the same Instagram profile and business.
    // The browser cannot supply any asset ID for a business inventory request.
    const linked = await read(pageId, { fields: "id,business{id},instagram_business_account{id}" });
    if (
      linked.id !== pageId ||
      linked.instagram_business_account?.id !== igId ||
      linked.business?.id !== businessId ||
      (businessId !== undefined && !/^\d+$/u.test(businessId))
    )
      throw new InstagramSearchPermissionError("Inventory connection changed");
    const page = await read(businessId ? businessId + "/owned_product_catalogs" : pageId + "/product_catalogs", {
      fields: "id,name",
      limit: "5",
    });
    if (!Array.isArray(page.data)) throw new Error("Missing inventory catalogs");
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
    // Read the edge directly. A profile response can omit an expanded field even
    // when the app lacks access. Only a successful empty edge proves an empty list.
    const { data: catalogs } = await read(igId + "/available_catalogs", {
      fields: "catalog_id,catalog_name",
      limit: "100",
    });
    if (!Array.isArray(catalogs)) throw new Error("Instagram catalog access unavailable");
    const availableCatalogs = catalogs.flatMap((catalog) => {
      const id = catalog.catalog_id ?? catalog.id;
      if (typeof id !== "string" || !/^\d+$/.test(id)) throw new Error("Invalid Instagram catalog ID");
      return [{ id, label: catalog.catalog_name || catalog.name || id }];
    });
    if (kind === "catalog") return availableCatalogs;
    // The browser can only narrow the list returned by Instagram for this profile.
    const results = await Promise.all(
      availableCatalogs
        .map((catalog) => catalog.id)
        .filter((id) => !catalogId || catalogId === id)
        .slice(0, 5)
        .map((id) =>
          read(igId + "/catalog_product_search", {
            catalog_id: id,
            q: query,
            fields: "product_id,product_name",
            limit: "10",
          }),
        ),
    );
    items = results.flatMap((page) => {
      if (!Array.isArray(page.data)) throw new Error("Missing Instagram product search results");
      return page.data;
    });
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
