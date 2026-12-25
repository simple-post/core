import { appSettings } from "@/lib/config/runtime";

export function linkedinNativeHistoryEnabled(): boolean {
  return appSettings.NATIVE_POST_HISTORY_LINKEDIN_ENABLED === "true";
}
