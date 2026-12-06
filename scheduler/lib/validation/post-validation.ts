import { isSocialPlatformEnabled } from "@/lib/config";

import { validatePostContent, type ResolvedPostInput, type ValidationAccount } from "./post-content-validation";

export type {
  PlatformValidationResponse,
  ValidationResultByPlatform,
  ValidationSummary,
} from "./post-content-validation";

export function validatePostForResolvedAccounts<Account extends ValidationAccount>(params: ResolvedPostInput<Account>) {
  return validatePostContent({ ...params, isPlatformEnabled: isSocialPlatformEnabled });
}
