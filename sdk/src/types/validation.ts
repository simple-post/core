import type { Platform } from "./post";

export type ValidationSeverity = "error" | "warning";

/** Allowlisted provider evidence. Never includes request configuration or arbitrary response bodies. */
export interface CredentialRejection {
  reason: "session_revoked" | "authorization_removed";
  code: number;
  status?: number;
  subcode?: number;
  traceId?: string;
}

export interface ValidationIssue {
  // "common" is used for cross-account / post-level issues (e.g. "thread has
  // no thread-capable accounts"); otherwise this is a Platform.
  platform: Platform | "common";
  severity: ValidationSeverity;
  code: string;
  message: string;
  // Path-style field identifier. Per-platform validators emit "text", "media",
  // etc.; the post-level validator may prefix with a thread index, e.g.
  // "thread[2].text" or "thread".
  field?: string;
  limit?: number;
  actual?: number;
  credentialRejection?: CredentialRejection;
  meta?: Record<string, unknown>;
}

export interface ValidationResult {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  isValid: boolean;
}

export interface PlatformValidationRules {
  text?: {
    maxLength?: number; // text-only posts
    maxUniqueLinks?: number; // per post, including each reply in a thread
    /** Classic short-post length (e.g. X 280); UI may show this until text exceeds it when maxLength is higher. */
    standardMaxLength?: number;
    maxCaptionLength?: number; // captions when media is attached
    maxCaptionLengthByMediaType?: {
      image?: number;
      video?: number;
    };
  };
  media?: {
    requiresMedia?: boolean;
    minCount?: number;
    maxCount?: number;
    maxImages?: number;
    maxVideos?: number;
    maxDocuments?: number;
    allowsMixed?: boolean;
  };
  video?: {
    requiresVideo?: boolean;
    maxSizeBytes?: number;
    maxDurationSec?: number;
    maxTitleLength?: number;
    maxDescriptionLength?: number;
  };
  image?: {
    maxSizeBytes?: number;
  };
  document?: {
    maxSizeBytes?: number;
    maxPages?: number;
    supportedFormats?: string[];
  };
  notes?: string[];
}
