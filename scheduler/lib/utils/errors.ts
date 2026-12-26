import { type NextRequest, NextResponse } from "next/server";

import { ZodError } from "zod";

import { localeFromRequestHeaders, type Locale } from "@/lib/i18n/locales";
import { schemaErrorMap } from "@/lib/i18n/schema-display";
import {
  authoredError,
  canonicalMessage,
  createServerCopy,
  displayError,
  serverMessage,
  type AuthoredMessage,
} from "@/lib/i18n/server";
import { validationDetails } from "@/lib/i18n/validation-display";
import { apiLogger, serializeError } from "@/lib/logger";
import { diagnosticText, flatErrorFields } from "@/lib/logger/error-fields";
import { requestErrorContext } from "@/lib/logger/request-context";
import { isSensitiveKey } from "@/lib/logger/sensitive-keys";

/**
 * Recursively sanitizes an object for JSON/Prisma storage by removing
 * non-serializable values (functions, streams, circular refs, etc.)
 */
export function sanitizeForJson<T>(value: T): unknown {
  const ancestors = new WeakSet<object>();
  const skipKeys = new Set([
    "config",
    "request",
    "headers",
    "paramsSerializer",
    "validateStatus",
    "transformRequest",
    "transformResponse",
    "adapter",
    "errorRedactor",
  ]);
  const visit = (item: unknown, depth: number): unknown => {
    if (item === null || item === undefined) return item;
    if (typeof item === "function" || typeof item === "symbol") return undefined;
    if (typeof item === "number") return Number.isFinite(item) ? item : null;
    if (typeof item === "bigint") return item.toString();
    if (typeof item === "string") {
      return item
        .replaceAll(/Bearer\s+[^\s"'<>]+/gi, "Bearer [REDACTED]")
        .replaceAll(
          /([?&](?:handoffToken|access_token|refresh_token|client_secret|api_key|token)=)[^&\s"'<>]*/gi,
          "$1[REDACTED]",
        )
        .replaceAll(/(api\.telegram\.org\/bot)[^/\s]+/gi, "$1[REDACTED]");
    }
    if (typeof item !== "object") return item;
    if (item instanceof Date) return item.toJSON();
    if (depth > 12) return "[Truncated]";
    if (ancestors.has(item)) return "[Circular]";
    if ("pipe" in item) return undefined;
    ancestors.add(item);
    try {
      if (Array.isArray(item)) return item.map((entry) => visit(entry, depth + 1));
      const obj = item as Record<string, unknown>;
      const result: Record<string, unknown> = {};
      // Never invoke provider toJSON methods: Axios includes credentials in config.
      if (item instanceof Error) {
        result.name = item.name;
        result.message = visit(item.message, depth + 1);
        result.stack = visit(item.stack, depth + 1);
        if (item.cause) result.cause = visit(item.cause, depth + 1);
      }
      for (const [key, entry] of Object.entries(obj)) {
        if (skipKeys.has(key)) continue;
        const sanitized = isSensitiveKey(key) ? "[REDACTED]" : visit(entry, depth + 1);
        if (sanitized !== undefined) result[key] = sanitized;
      }
      return result;
    } finally {
      ancestors.delete(item);
    }
  };
  return visit(value, 0);
}

/**
 * Base error class for API errors
 */
export class ApiError extends Error {
  /** Additive UI reason; the existing public error code remains unchanged. */
  public reason?: "INVALID_SCHEDULED_TIME" | "PLAN_LIMIT" | "TRIAL_ALLOWANCE" | "TRIAL_EXPIRED";
  constructor(
    message: string | AuthoredMessage,
    public statusCode: number = 500,
    public code?: string,
    /** Structured diagnostics written to server logs but never returned to API clients. */
    public logContext?: Record<string, unknown>,
  ) {
    super(canonicalMessage(message));
    if (typeof message !== "string") authoredError(this, message);
    // Constructor names are minified in production bundles. Subclasses assign
    // a stable public name so logs and alerts never degrade to values like `i`.
    this.name = "ApiError";
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Unauthorized error (401)
 */
export class UnauthorizedError extends ApiError {
  constructor(message: string | AuthoredMessage = serverMessage("Unauthorized")) {
    super(message, 401, "UNAUTHORIZED");
    this.name = "UnauthorizedError";
  }
}

/**
 * Payment required error (402)
 */
export class PaymentRequiredError extends ApiError {
  constructor(
    message: string | AuthoredMessage = serverMessage("An active subscription is required"),
    logContext?: Record<string, unknown>,
    reason?: ApiError["reason"],
  ) {
    super(message, 402, "PAYMENT_REQUIRED", logContext);
    this.name = "PaymentRequiredError";
    this.reason = reason;
  }
}

/**
 * Forbidden error (403)
 */
export class ForbiddenError extends ApiError {
  constructor(
    message: string | AuthoredMessage = serverMessage("Forbidden"),
    logContext?: Record<string, unknown>,
    reason?: ApiError["reason"],
  ) {
    super(message, 403, "FORBIDDEN", logContext);
    this.name = "ForbiddenError";
    this.reason = reason;
  }
}

/**
 * Not found error (404)
 */
export class NotFoundError extends ApiError {
  constructor(message: string | AuthoredMessage = serverMessage("Resource not found")) {
    super(message, 404, "NOT_FOUND");
    this.name = "NotFoundError";
  }
}

/**
 * Bad request error (400)
 */
export class BadRequestError extends ApiError {
  constructor(message: string | AuthoredMessage = serverMessage("Bad request"), reason?: ApiError["reason"]) {
    super(message, 400, "BAD_REQUEST");
    this.name = "BadRequestError";
    this.reason = reason;
  }
}

/**
 * Validation error (400) with structured details
 */
export class ValidationError extends ApiError {
  constructor(
    public details: unknown,
    message: string | AuthoredMessage = serverMessage("Validation failed"),
  ) {
    super(message, 400, "VALIDATION_ERROR");
    this.name = "ValidationError";
  }
}

/**
 * Conflict error (409)
 */
export class ConflictError extends ApiError {
  constructor(message: string | AuthoredMessage = serverMessage("Resource conflict"), reason?: ApiError["reason"]) {
    super(message, 409, "CONFLICT");
    this.name = "ConflictError";
    this.reason = reason;
  }
}

/**
 * Gone error (410)
 */
export class GoneError extends ApiError {
  constructor(message: string | AuthoredMessage = serverMessage("Resource is no longer available")) {
    super(message, 410, "GONE");
    this.name = "GoneError";
  }
}

/**
 * Internal server error (500)
 */
export class InternalServerError extends ApiError {
  constructor(message: string | AuthoredMessage = serverMessage("Internal server error")) {
    super(message, 500, "INTERNAL_SERVER_ERROR");
    this.name = "InternalServerError";
  }
}

function formatZodErrorMessage(error: ZodError): string {
  const issue = error.issues[0];
  if (!issue) {
    return "Invalid request";
  }

  const path = issue.path.length > 0 ? issue.path.join(".") : "";
  return path ? `${path}: ${issue.message}` : issue.message;
}

/**
 * Builds the structured log payload for an ApiError, surfacing its private
 * logContext as top-level fields for log querying.
 */
export function apiErrorLogPayload(error: ApiError): Record<string, unknown> {
  return {
    err: serializeError(error),
    // Keep the canonical nested error while also exposing the two fields that
    // alerting systems can reliably interpolate without nested-object access.
    error: error.name,
    errorMessage: error.message,
    statusCode: error.statusCode,
    code: error.code,
    ...error.logContext,
    ...flatErrorFields(error),
    ...(error instanceof ValidationError && validationLogFields(error.details)),
  };
}

function validationLogFields(details: unknown): Record<string, string | number> {
  if (!details || typeof details !== "object") return {};
  const summary = (details as { summary?: { errors?: unknown[] } }).summary;
  const issues = summary?.errors;
  if (!Array.isArray(issues)) return {};
  return {
    validationIssueCount: issues.length,
    validationIssues: JSON.stringify(
      issues.slice(0, 20).map((issue) => {
        if (!issue || typeof issue !== "object") return {};
        const entry = issue as Record<string, unknown>;
        const fields: Record<string, string | number> = Object.fromEntries(
          ["platform", "code", "field", "message"]
            .filter((key) => typeof entry[key] === "string")
            .map((key) => [key, diagnosticText(entry[key] as string)]),
        );
        const rejection = entry.credentialRejection;
        if (rejection && typeof rejection === "object") {
          const evidence = rejection as Record<string, unknown>;
          for (const key of ["reason", "status", "code", "subcode", "traceId"]) {
            const value = evidence[key];
            if (typeof value === "string") fields[`provider.${key}`] = diagnosticText(value);
            else if (typeof value === "number" && Number.isFinite(value)) fields[`provider.${key}`] = value;
          }
        }
        return fields;
      }),
    ),
  };
}

/**
 * Handles errors and returns appropriate NextResponse
 */
export function handleApiError(error: unknown): NextResponse;
export function handleApiError(error: unknown, req: NextRequest): Promise<NextResponse>;
export function handleApiError(error: unknown, req?: NextRequest): NextResponse | Promise<NextResponse> {
  if (req)
    return requestErrorContext(req).then((context) =>
      respondToApiError(error, context, localeFromRequestHeaders(req.headers)),
    );
  return respondToApiError(error, {});
}

function respondToApiError(error: unknown, context: Record<string, unknown>, locale?: Locale): NextResponse {
  const reference = error instanceof ApiError || error instanceof ZodError ? undefined : crypto.randomUUID();
  // Log error with structured logging
  if (error instanceof ApiError) {
    const payload = { ...context, ...apiErrorLogPayload(error) };
    if (error.statusCode >= 500) {
      apiLogger.error(payload, "API error occurred");
    } else {
      apiLogger.warn(payload, "API request rejected");
    }
  } else if (error instanceof ZodError) {
    apiLogger.warn(
      {
        ...context,
        errorMessage: diagnosticText(formatZodErrorMessage(error)),
        statusCode: 400,
        code: "VALIDATION_ERROR",
      },
      "API request rejected",
    );
  } else {
    apiLogger.error({ ...context, reference, err: serializeError(error) }, "Unexpected API error");
  }

  if (error instanceof ApiError) {
    return NextResponse.json(
      {
        error: displayError(error, locale),
        code: error.code,
        ...(error.reason && { reason: error.reason }),
        ...(error instanceof ValidationError && { details: validationDetails(error.details, locale ?? "en") }),
      },
      { status: error.statusCode },
    );
  }

  if (error instanceof ZodError) {
    const copy = createServerCopy(locale ?? "en");
    const errorMap = schemaErrorMap(copy);
    const issues = error.issues.map((issue) => {
      const translated =
        !locale || locale === "en"
          ? issue.message
          : issue.code === "custom"
            ? copy(issue.message)
            : errorMap(issue as never);
      return {
        ...issue,
        message: typeof translated === "string" ? translated : (translated?.message ?? copy(issue.message)),
      };
    });
    const first = issues[0];
    const message = first
      ? first.path.length > 0
        ? `${first.path.join(".")}: ${first.message}`
        : first.message
      : copy("Invalid request");
    return NextResponse.json(
      {
        error: message,
        code: "VALIDATION_ERROR",
        details: issues,
      },
      { status: 400 },
    );
  }

  // Handle unknown errors
  const message = createServerCopy(locale ?? "en")("Internal server error");
  return NextResponse.json(
    {
      error: message,
      reference,
      code: "INTERNAL_SERVER_ERROR",
    },
    { status: 500 },
  );
}

/**
 * Wraps an API route handler with error handling
 */
export function withErrorHandling(handler: (req: NextRequest, context?: unknown) => Promise<NextResponse>) {
  return async (req: NextRequest, context?: unknown): Promise<NextResponse> => {
    try {
      return await handler(req, context);
    } catch (error) {
      return handleApiError(error, req);
    }
  };
}
