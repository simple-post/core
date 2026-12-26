import { getAccountDisplayName, getPlatformName } from "@/components/visual/platforms";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import type { ConnectedAccount } from "@/types";

/** Names where a draft goes, because publishing cannot be undone from SimplePost. */
export function postNowQuestion(accounts: ConnectedAccount[], copy: SourceCopy, locale: string): string {
  if (accounts.length === 0)
    return copy("It goes out right away. Published posts can only be removed on each network.");
  return copy("It goes out right away to {{accounts}}. Published posts can only be removed on each network.", {
    accounts: new Intl.ListFormat(locale).format(
      accounts.map((account) => `${getPlatformName(account.platform)} (${getAccountDisplayName(account)})`),
    ),
  });
}
