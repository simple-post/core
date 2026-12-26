import type { ReactNode } from "react";

import { pageMetadata } from "@/lib/i18n/page-metadata";

import { ScheduleDraftLayout } from "./draft-layout";

export const generateMetadata = () => pageMetadata((t) => t("createPost"));

export default function ScheduleLayout({ children }: { children: ReactNode }) {
  return <ScheduleDraftLayout>{children}</ScheduleDraftLayout>;
}
