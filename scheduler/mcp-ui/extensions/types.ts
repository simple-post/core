import type { BillingTrialStatus } from "@/lib/billing/subscriptions";
import type { editorContentSchema } from "@/lib/mcp/extensions/contracts";
import type { loadWorkspace, readEditor, validateEditor } from "@/lib/mcp/extensions/workspace";

import type { z } from "zod";

export type WorkspaceData = Awaited<ReturnType<typeof loadWorkspace>> & {
  accountsUrl: string;
  canWrite: boolean;
  hostedBilling?: boolean;
  trial?: BillingTrialStatus | null;
  profileInitial?: string | null;
  canValidate: boolean;
  analyticsEnabled?: boolean;
  inboxEnabled?: boolean;
  teamWorkspacesEnabled?: boolean;
  canCollaborate?: boolean;
  imageFittingEnabled: boolean;
  instagramPublishingEnabled?: boolean;
  instagramAdvancedEnabled?: boolean;
  onboarding?: { dismissalId: string; trialDays: number | null } | null;
  requestedPostId?: string | null;
  videoEditorEnabled?: boolean;
  photoVideoEnabled?: boolean;
  openPhotoVideo?: boolean;
  openVideo?: boolean;
  videoEditorUrl?: string;
};
export type EditorData = Awaited<ReturnType<typeof readEditor>>;
export type EditorContent = z.infer<typeof editorContentSchema>;
export type Validation = Awaited<ReturnType<typeof validateEditor>>;
