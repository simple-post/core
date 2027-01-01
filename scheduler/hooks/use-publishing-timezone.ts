"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useBillingStatus } from "@/hooks/use-billing";
import { useSession } from "@/lib/auth/auth-client";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { ApiResponseError } from "@/lib/utils/api-response-error";

interface PublishingTimeZone {
  timeZone: string;
  timeZoneConfirmed: boolean;
}

const ENDPOINT = "/api/v1/publishing-preferences";

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function useTimeZoneKey() {
  const { data: session } = useSession();
  return ["publishing-timezone", session?.user.id] as const;
}

/** The timezone assistants use to read posting slots. The web app itself shows the browser's local time. */
export function usePublishingTimeZone() {
  const key = useTimeZoneKey();
  const { data: billing } = useBillingStatus();
  return useQuery({
    queryKey: key,
    enabled: !!key[1] && !!(billing?.active || billing?.selfHosted),
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<PublishingTimeZone> => {
      const response = await fetch(ENDPOINT, { cache: "no-store" });
      if (!response.ok)
        throw new ApiResponseError(
          await response.json().catch(() => null),
          "Publishing timezone unavailable",
          response.status,
        );
      const { timeZone, timeZoneConfirmed } = await response.json();
      return { timeZone, timeZoneConfirmed };
    },
  });
}

export function useSavePublishingTimeZone() {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  const key = useTimeZoneKey();
  return useMutation({
    mutationFn: async (timeZone: string) => {
      const response = await fetch(ENDPOINT, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeZone }),
      });
      if (!response.ok)
        throw new ApiResponseError(
          await response.json().catch(() => null),
          copy("Could not save the timezone. Try again."),
          response.status,
        );
      return timeZone;
    },
    onSuccess: (timeZone) => queryClient.setQueryData<PublishingTimeZone>(key, { timeZone, timeZoneConfirmed: true }),
  });
}
