import { useContext, useMemo } from "react";

import { SectionNavigation } from "@/components/visual/section-link";

// The widget has one page. Pushing a route opens the matching section or the web app;
// replacing one only tidies the web address, which does not exist here.
export function useRouter() {
  const navigate = useContext(SectionNavigation);
  return useMemo(() => ({ push: (href: string) => navigate?.(href), replace: () => {} }), [navigate]);
}
