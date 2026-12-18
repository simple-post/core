import { FIRST_COMMENT_MAX_DELAY_MINUTES, FIRST_COMMENT_MAX_LENGTH, type FirstCommentSettings } from "@simple-post/sdk";

import type { AccountOptionsMap, AccountResultsMap, FirstCommentStatus } from "@/types";

import { buildFirstCommentTargetFromResult, type FirstCommentTargetAccount } from "./targets";

export const DEFAULT_FIRST_COMMENT_SETTINGS: FirstCommentSettings = {
  enabled: false,
  text: "",
  delayMinutes: 0,
};

export function normalizeFirstCommentSettings(
  value: Partial<FirstCommentSettings> | null | undefined,
): FirstCommentSettings {
  const rawDelay = value?.delayMinutes;
  const delayMinutes =
    typeof rawDelay === "number" && Number.isFinite(rawDelay) && rawDelay >= 0
      ? Math.min(Math.round(rawDelay), FIRST_COMMENT_MAX_DELAY_MINUTES)
      : DEFAULT_FIRST_COMMENT_SETTINGS.delayMinutes;

  const text = typeof value?.text === "string" ? value.text.slice(0, FIRST_COMMENT_MAX_LENGTH) : "";

  return {
    enabled: value?.enabled === true,
    text,
    delayMinutes,
  };
}

export function hasFirstCommentTargets(options: {
  accountResults: AccountResultsMap | null | undefined;
  accounts: FirstCommentTargetAccount[];
  accountOptions?: AccountOptionsMap | null;
}): boolean {
  const results = options.accountResults ?? {};
  return options.accounts.some(
    (account) =>
      buildFirstCommentTargetFromResult(
        account.id,
        account.platform,
        account.scope,
        results[account.id],
        options.accountOptions,
      ) !== null,
  );
}

export function buildPublishedFirstCommentState(options: {
  enabled: boolean;
  text: string | null | undefined;
  delayMinutes: number;
  accountResults: AccountResultsMap | null | undefined;
  accounts: FirstCommentTargetAccount[];
  accountOptions?: AccountOptionsMap | null;
  publishedAt: Date;
}): {
  firstCommentDueAt: Date | null;
  firstCommentStatus: FirstCommentStatus;
  shouldDispatchImmediately: boolean;
} {
  if (
    !options.enabled ||
    !options.text?.trim() ||
    !hasFirstCommentTargets({
      accountResults: options.accountResults,
      accounts: options.accounts,
      accountOptions: options.accountOptions,
    })
  ) {
    return {
      firstCommentDueAt: null,
      firstCommentStatus: "not_applicable",
      shouldDispatchImmediately: false,
    };
  }

  const delayMinutes = Math.max(0, Math.round(options.delayMinutes));
  if (delayMinutes === 0) {
    return {
      firstCommentDueAt: options.publishedAt,
      firstCommentStatus: "pending",
      shouldDispatchImmediately: true,
    };
  }

  return {
    firstCommentDueAt: new Date(options.publishedAt.getTime() + delayMinutes * 60 * 1000),
    firstCommentStatus: "scheduled",
    shouldDispatchImmediately: false,
  };
}
