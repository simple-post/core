import type { BillingTrialStatus } from "@/lib/billing/subscriptions";
import type { editorContentSchema } from "@/lib/mcp/extensions/contracts";
import type { loadWorkspace, readEditor, validateEditor } from "@/lib/mcp/extensions/workspace";

import type { Feature } from "@prisma/client";
import type { z } from "zod";

export type WorkspaceData = Awaited<ReturnType<typeof loadWorkspace>> & {
  accountsUrl: string;
  /** The web app's feature list for this user. Absent only when an older release answered. */
  features?: Feature[];
  canWrite: boolean;
  hostedBilling?: boolean;
  trial?: BillingTrialStatus | null;
  profileInitial?: string | null;
  canValidate: boolean;
  canCollaborate?: boolean;
  onboarding?: { dismissalId: string; trialDays: number | null } | null;
  requestedPostId?: string | null;
  /** Needs the media scopes as well as the feature, so the server decides. */
  photoVideoEnabled?: boolean;
  openPhotoVideo?: boolean;
  openVideo?: boolean;
  videoEditorUrl?: string;
};
export type EditorData = Awaited<ReturnType<typeof readEditor>>;
export type EditorContent = z.infer<typeof editorContentSchema>;
export type Validation = Awaited<ReturnType<typeof validateEditor>>;
