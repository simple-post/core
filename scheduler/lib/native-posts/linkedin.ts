export function linkedinNativeHistoryEnabled(): boolean {
  return process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED === "true";
}
