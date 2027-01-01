import { serverMessage, type AuthoredMessage } from "@/lib/i18n/server";
import { ApiError, ValidationError } from "@/lib/utils/errors";

export type McpErrorStage =
  | "tool_input"
  | "source_download"
  | "media_validation"
  | "storage_upload"
  | "billing"
  | "tool_execution";

export type McpErrorRecovery =
  | "retry_same"
  | "retry_with_image_fit"
  | "retry_with_url_or_reattach"
  | "reattach"
  | "replace_media"
  | "stop";

export interface McpErrorDiagnostic {
  code: string;
  stage: McpErrorStage;
  recovery: McpErrorRecovery;
  maxAutomaticRetries: number;
  message: string;
  suggestion?: string;
}

export const MCP_ERROR_INSTRUCTIONS =
  "Tool failures include a machine-readable SIMPLEPOST_ERROR object with code, stage, recovery, maxAutomaticRetries, and supportId. Offer the user any suggestion before changing text or timing. Follow recovery exactly: retry the same call only for retry_same, and never more than maxAutomaticRetries; for retry_with_image_fit, the failure message names an automatic fix for the attached images — follow it and repeat the same call once with the option it names; for retry_with_url_or_reattach, use an already available public URL once or ask the user to reattach; for reattach, replace_media, or stop, do not automatically repeat the failed call. Include supportId when reporting an unresolved failure.";

export class McpToolError extends ApiError {
  readonly suggestion?: string;
  readonly stage: McpErrorStage;
  readonly recovery: McpErrorRecovery;
  readonly maxAutomaticRetries: number;

  constructor(
    options: Omit<McpErrorDiagnostic, "message"> & {
      message: string | AuthoredMessage;
      statusCode?: number;
      logContext?: Record<string, unknown>;
    },
  ) {
    super(options.message, options.statusCode ?? 400, options.code, options.logContext);
    this.name = "McpToolError";
    this.suggestion = options.suggestion;
    this.stage = options.stage;
    this.recovery = options.recovery;
    this.maxAutomaticRetries = options.maxAutomaticRetries;
  }
}

export function mediaSourceExpiredError(cause?: unknown): McpToolError {
  const error = new McpToolError({
    code: "MEDIA_SOURCE_EXPIRED",
    stage: "source_download",
    recovery: "replace_media",
    maxAutomaticRetries: 0,
    message: serverMessage("The media URL is missing or expired. Provide a fresh public URL or reattach the file."),
  });
  if (cause !== undefined) error.cause = cause;
  return error;
}

/**
 * User-correctable 4xx tool outcomes are operationally useful, but they are not
 * application failures. Keeping this decision in one place prevents a caller
 * from accidentally paging on validation, billing, permission, or input
 * feedback while preserving error alerts for unexpected/5xx failures.
 */
export function mcpToolLogLevel(error: unknown): "warn" | "error" {
  return error instanceof ApiError && error.statusCode < 500 ? "warn" : "error";
}

export function isMcpBillingDenial(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.code === "PAYMENT_REQUIRED" ||
      (error.code === "FORBIDDEN" && typeof error.logContext?.billingActive === "boolean"))
  );
}

export function toMcpErrorDiagnostic(error: unknown): McpErrorDiagnostic {
  if (error instanceof McpToolError) {
    return {
      code: error.code ?? "MCP_TOOL_FAILED",
      stage: error.stage,
      recovery: error.recovery,
      maxAutomaticRetries: error.maxAutomaticRetries,
      message: error.message,
      ...(error.suggestion ? { suggestion: error.suggestion } : {}),
    };
  }

  const noFreeSlot =
    error instanceof ValidationError &&
    error.details !== null &&
    typeof error.details === "object" &&
    "reason" in error.details &&
    error.details.reason === "NO_FREE_POSTING_SLOT";
  const billingDenied = isMcpBillingDenial(error);
  const message = error instanceof Error ? error.message : String(error);
  return {
    code: error instanceof ApiError && error.code ? error.code : "MCP_TOOL_FAILED",
    ...(noFreeSlot
      ? {
          suggestion:
            "Offer to add slots in Settings or ask for an explicit future time and time zone. Only use schedule mode with a time the user approved.",
        }
      : {}),
    stage: billingDenied ? "billing" : "tool_execution",
    recovery: "stop",
    maxAutomaticRetries: 0,
    message:
      message + (billingDenied ? " Do not retry until the user changes their plan or allowance in SimplePost." : ""),
  };
}
