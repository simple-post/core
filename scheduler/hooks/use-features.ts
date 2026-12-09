"use client";

import { type Feature } from "@prisma/client";
import { useQuery } from "@tanstack/react-query";

import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

type UiFeature = Feature | "PARTNER_CONNECTION" | "INSTAGRAM_FACEBOOK_LOGIN";

export function useFeatures() {
  const { copy } = useUiCopy();
  const { data: session } = useSession();
  const query = useQuery({
    queryKey: ["features", session?.user.id],
    enabled: !!session?.user.id,
    queryFn: async (): Promise<UiFeature[]> => {
      const response = await fetch("/api/v1/features", { cache: "no-store" });
      if (!response.ok) throw new Error(copy("Failed to fetch features"));
      const data: { features: UiFeature[] } = await response.json();
      return data.features;
    },
  });
  return {
    isPending: query.isPending,
    hasFeature: (feature: UiFeature) => !!session?.user.id && query.isSuccess && query.data.includes(feature),
  };
}
