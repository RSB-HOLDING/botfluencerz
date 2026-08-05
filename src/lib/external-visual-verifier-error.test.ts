import assert from "node:assert/strict";
import test from "node:test";

import { createErrorResponse } from "@/lib/api-errors";
import {
  EXTERNAL_VISUAL_VERIFIER_RETRY_AFTER_SECONDS,
  externalVisualVerifierUnavailable,
} from "@/lib/external-visual-verifier-error";

test("external visual dependency failures are machine-recoverable", async () => {
  const response = createErrorResponse(
    externalVisualVerifierUnavailable(
      "first_identity_visual_verifier",
      "visual_identity_verifier_http_503",
    ),
    503,
  );

  assert.equal(response.status, 503);
  assert.equal(
    response.headers.get("retry-after"),
    String(EXTERNAL_VISUAL_VERIFIER_RETRY_AFTER_SECONDS),
  );
  assert.deepEqual(await response.json(), {
    code: "EXTERNAL_SERVICE_ERROR",
    message:
      "External service error (first_identity_visual_verifier). Please try again.",
    retryable: true,
    retryAfterSeconds: EXTERNAL_VISUAL_VERIFIER_RETRY_AFTER_SECONDS,
    details: {
      service: "first_identity_visual_verifier",
      reason: "visual_identity_verifier_http_503",
      recovery:
        "retry_on_or_after_retry_after_without_changing_identity_or_media",
    },
    status: 503,
  });
});

test("external visual dependency failures never expose unsafe provider text", () => {
  const error = externalVisualVerifierUnavailable(
    "visual_identity_verifier",
    "upstream said api-key=secret\nstack trace",
  );

  assert.deepEqual(error.details, {
    service: "visual_identity_verifier",
    reason: "verifier_unavailable",
    recovery:
      "retry_on_or_after_retry_after_without_changing_identity_or_media",
  });
});
