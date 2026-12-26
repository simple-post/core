import type { ReactNode } from "react";

import { pageMetadata } from "@/lib/i18n/page-metadata";

export const generateMetadata = () => pageMetadata((t) => t("aiIntegrations"));

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
