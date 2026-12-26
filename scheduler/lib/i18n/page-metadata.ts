import { getUiTranslation } from "./request";

import type { SourceCopy } from "./source-copy";
import type { createTranslator, MessageKey } from "./translate";
import type { Metadata } from "next";

/** Names a section in its browser tab, so several open SimplePost tabs can be told apart. */
export async function pageMetadata(
  title: (t: ReturnType<typeof createTranslator>, copy: SourceCopy) => string,
): Promise<Metadata> {
  const { t } = await getUiTranslation();
  return { title: `${title(t, (source, values) => t(source as MessageKey, values))} - SimplePost` };
}
