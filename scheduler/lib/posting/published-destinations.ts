import { normalizePlatformId } from "@/components/visual/platforms";
import type { ConnectedAccount, SocialPost } from "@/types";

// A disconnect removes the relation on old posts. Successful publish results
// retain the original platform and the keys for any custom content.
export function publishedDestinations(
  post: SocialPost,
  accounts: Pick<ConnectedAccount, "id" | "platform">[],
): SocialPost {
  if (post.status !== "published") return post;
  const available = new Map(accounts.map((a) => [a.id, a]));
  const results = Object.entries(post.accountResults ?? {}).filter(([, result]) => result.success);
  const ids = new Set(
    post.accountIds.filter((id) => available.has(id) && post.accountResults?.[id]?.success !== false),
  );
  const options = { ...post.accountOptions };
  const overrides = { ...post.accountOverrides };
  for (const [key, result] of results) {
    const old = result.accountId || key;
    const platform = normalizePlatformId(result.platform);
    if (available.has(old)) {
      ids.add(old);
      continue;
    }
    const matches = accounts.filter((a) => normalizePlatformId(a.platform) === platform);
    // Never guess between profiles, or overwrite another account's variant.
    if (
      matches.length !== 1 ||
      ids.has(matches[0].id) ||
      results.filter(([, r]) => normalizePlatformId(r.platform) === platform).length !== 1
    )
      continue;
    const id = matches[0].id;
    ids.add(id);
    if (options[old]) options[id] = options[old];
    if (overrides[old]) overrides[id] = overrides[old];
  }
  return { ...post, accountIds: [...ids], accountOptions: options, accountOverrides: overrides };
}
