import { trackEvent } from "@/lib/analytics/plausible";
import type { Interval, PlanKey } from "@/lib/billing/plans";
import { sourceCopy, type SourceCopy } from "@/lib/i18n/source-copy";

async function parseApiError(response: Response, copy: SourceCopy): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return data.error || data.message || copy("Request failed with status {{status}}", { status: response.status });
}

/**
 * Open Stripe Checkout for a plan. Navigates away on success, so callers only
 * need to handle the throw. Shared by every upgrade entry point (plan grid,
 * trial-expired dialog) so they cannot drift apart.
 */
export async function startPlanCheckout(
  planKey: PlanKey,
  copy: SourceCopy = sourceCopy,
  interval: Interval = "monthly",
): Promise<never> {
  const response = await fetch("/api/billing/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ planKey, interval }),
  });

  if (!response.ok) {
    throw new Error(await parseApiError(response, copy));
  }

  const data = (await response.json()) as { url?: string; checkoutStarted?: boolean };
  if (!data.url) {
    throw new Error(copy("Stripe did not return a checkout URL"));
  }

  if (data.checkoutStarted) {
    await Promise.race([
      new Promise<void>((resolve) => trackEvent("Checkout Started", { plan: planKey, interval }, () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 250)),
    ]);
  }
  window.location.href = data.url;
  // The navigation above ends this task; never resolves.
  return new Promise<never>(() => {});
}
