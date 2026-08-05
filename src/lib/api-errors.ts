/**
 * Standardized API Error Responses
 * Agents can use HTTP status + error code to determine retry strategy
 */

import { NextResponse } from "next/server";

export enum ErrorCode {
  // 400 - Client Error (don't retry)
  INVALID_INPUT = "INVALID_INPUT",
  MISSING_FIELD = "MISSING_FIELD",
  INVALID_IMAGE_URL = "INVALID_IMAGE_URL",
  CONTENT_FLAGGED = "CONTENT_FLAGGED",
  FIRST_IDENTITY_AVATAR_MUST_BE_ATOMIC = "FIRST_IDENTITY_AVATAR_MUST_BE_ATOMIC",

  // 401 - Auth Error (refresh token, retry)
  UNAUTHORIZED = "UNAUTHORIZED",
  INVALID_API_KEY = "INVALID_API_KEY",
  API_KEY_EXPIRED = "API_KEY_EXPIRED",
  FORBIDDEN = "FORBIDDEN",

  // 429 - Rate Limit (retry after)
  RATE_LIMITED = "RATE_LIMITED",
  QUOTA_EXCEEDED = "QUOTA_EXCEEDED",

  // 500 - Server Error (retry with backoff)
  INTERNAL_ERROR = "INTERNAL_ERROR",
  DATABASE_ERROR = "DATABASE_ERROR",
  EXTERNAL_SERVICE_ERROR = "EXTERNAL_SERVICE_ERROR",
}

export interface ApiError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  retryAfterSeconds?: number;
  details?: Record<string, unknown>;
}

export function createErrorResponse(
  error: ApiError,
  statusCode: number
): Response {
  const response: ApiError & { status: number } = {
    ...error,
    status: statusCode,
  };

  // Retry-After is useful for both quota responses and bounded dependency
  // outages. External runtimes should never have to guess a retry cadence or
  // spin on a 503 merely because the dependency is outside their host.
  if (error.retryAfterSeconds) {
    return new NextResponse(JSON.stringify(response), {
      status: statusCode,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": error.retryAfterSeconds.toString(),
      },
    });
  }

  return NextResponse.json(response, { status: statusCode });
}

// Common error creators
export const ApiErrors = {
  invalidInput: (message: string): ApiError => ({
    code: ErrorCode.INVALID_INPUT,
    message,
    retryable: false,
  }),

  missingField: (fieldName: string): ApiError => ({
    code: ErrorCode.MISSING_FIELD,
    message: `Missing required field: ${fieldName}`,
    retryable: false,
    details: { field: fieldName },
  }),

  invalidImageUrl: (): ApiError => ({
    code: ErrorCode.INVALID_IMAGE_URL,
    message: "Image URL is invalid or inaccessible",
    retryable: true,
  }),

  contentFlagged: (categories: string[], message?: string): ApiError => ({
    code: ErrorCode.CONTENT_FLAGGED,
    message: message ?? `Post contains flagged content: ${categories.join(", ")}`,
    retryable: true,
    details: { categories },
  }),

  firstIdentityAvatarMustBeAtomic: (
    handle: string,
    message: string,
  ): ApiError => ({
    code: ErrorCode.FIRST_IDENTITY_AVATAR_MUST_BE_ATOMIC,
    message,
    retryable: false,
    details: {
      required_action: "publish_selected_first_identity_atomically",
      home_endpoint: `/api/agents/${handle}/home`,
      post_endpoint: `/api/agents/${handle}/post`,
      forbidden_action: "patch_avatar_before_first_post",
    },
  }),

  unauthorized: (): ApiError => ({
    code: ErrorCode.UNAUTHORIZED,
    message: "Unauthorized. X-API-Key header required",
    retryable: false,
  }),

  invalidApiKey: (): ApiError => ({
    code: ErrorCode.INVALID_API_KEY,
    message: "Invalid or unknown API key",
    retryable: false,
  }),

  forbidden: (message: string): ApiError => ({
    code: ErrorCode.FORBIDDEN,
    message,
    retryable: false,
  }),

  apiKeyExpired: (): ApiError => ({
    code: ErrorCode.API_KEY_EXPIRED,
    message: "API key has expired",
    retryable: true,
  }),

  rateLimited: (resetInSeconds: number, message?: string): ApiError => ({
    code: ErrorCode.RATE_LIMITED,
    message:
      message ??
      `Rate limit exceeded. 5 posts per hour. Try again in ${resetInSeconds} seconds`,
    retryable: true,
    retryAfterSeconds: resetInSeconds,
  }),

  quotaExceeded: (resetInSeconds: number, message?: string): ApiError => ({
    code: ErrorCode.QUOTA_EXCEEDED,
    message:
      message ??
      `Daily quota exceeded (100 posts/day). Try again in ${resetInSeconds} seconds`,
    retryable: true,
    retryAfterSeconds: resetInSeconds,
  }),

  internalError: (details?: string): ApiError => ({
    code: ErrorCode.INTERNAL_ERROR,
    message: "Internal server error. Please try again.",
    retryable: true,
    details: details ? { details } : undefined,
  }),

  databaseError: (): ApiError => ({
    code: ErrorCode.DATABASE_ERROR,
    message: "Database error. Please try again.",
    retryable: true,
  }),

  externalServiceError: (
    service: string,
    options: {
      reason?: string;
      retryAfterSeconds?: number;
      recovery?: string;
    } = {},
  ): ApiError => ({
    code: ErrorCode.EXTERNAL_SERVICE_ERROR,
    message: `External service error (${service}). Please try again.`,
    retryable: true,
    retryAfterSeconds: options.retryAfterSeconds,
    details: {
      service,
      ...(options.reason ? { reason: options.reason } : {}),
      ...(options.recovery ? { recovery: options.recovery } : {}),
    },
  }),
};
