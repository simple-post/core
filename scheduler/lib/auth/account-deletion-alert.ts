import { getAppUrl } from "@/lib/billing/stripe";
import { createLogger, serializeError } from "@/lib/logger";
import { sendTelegramOperatorAlert } from "@/lib/logger/telegram";

const log = createLogger("account-deletion");

// The deletion and privacy pages promise completion within this many days.
const COMPLETION_DAYS = 7;

/** Plain text for the operator channel. Never includes the user's name or email. */
export function formatAccountDeletionAlert(request: { id: string; requestedAt: Date }): string {
  const deadline = new Date(request.requestedAt.getTime() + COMPLETION_DAYS * 24 * 60 * 60_000);
  return [
    "SimplePost account deletion requested",
    `Complete it by ${deadline.toISOString().slice(0, 10)}. Requests are not processed automatically.`,
    `${getAppUrl()}/admin/account-deletion?id=${request.id}`,
  ].join("\n");
}

/** Best effort: the request is already saved and stays in the operator queue if the alert fails. */
export function notifyOperatorOfAccountDeletion(request: { id: string; requestedAt: Date }): void {
  void sendTelegramOperatorAlert(formatAccountDeletionAlert(request)).catch((error: unknown) =>
    log.warn({ err: serializeError(error) }, "Account deletion operator alert failed"),
  );
}
