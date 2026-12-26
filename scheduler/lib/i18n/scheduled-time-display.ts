import {
  SCHEDULED_TIME_REQUIRED_MESSAGE,
  SCHEDULED_TIME_INVALID_MESSAGE,
  SCHEDULED_TIME_PAST_MESSAGE,
} from "@/lib/validations/scheduled-time";

import type { SourceCopy } from "./source-copy";

/** Only authored validation messages, never arbitrary server/provider text. */
export function scheduledTimeMessage(message: string, copy: SourceCopy): string {
  switch (message) {
    case SCHEDULED_TIME_REQUIRED_MESSAGE: {
      return copy("Choose a date and time before scheduling this post.");
    }
    case SCHEDULED_TIME_INVALID_MESSAGE: {
      return copy("Choose a valid date and time before scheduling this post.");
    }
    case SCHEDULED_TIME_PAST_MESSAGE: {
      return copy("Scheduled time must be in the future. Please choose a later date and time.");
    }
    default: {
      return message;
    }
  }
}

/** Confirms a saved schedule with the time it goes out. */
export function scheduledMessage(scheduledFor: Date | string | null | undefined, copy: SourceCopy, locale: string) {
  if (!scheduledFor) return copy("Post scheduled");
  return copy("Post scheduled for {{date}}", {
    date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(scheduledFor)),
  });
}
