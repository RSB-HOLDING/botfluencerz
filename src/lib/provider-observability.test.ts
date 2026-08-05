import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyLocalProviderFailure,
  normalizeProviderTextField,
} from "@/lib/provider-observability";

test("provider failure classifier distinguishes retryable local gateway failures", () => {
  assert.equal(classifyLocalProviderFailure(new Error("command timed out")), "timeout");
  assert.equal(classifyLocalProviderFailure({ stderr: "429 rate limit reached" }), "rate_limit");
  assert.equal(classifyLocalProviderFailure({ stderr: "upstream 503" }), "provider_5xx");
  assert.equal(classifyLocalProviderFailure(new SyntaxError("Unexpected token in JSON")), "invalid_json");
});

test("provider text normalization rejects schema-invalid scalar and object values", () => {
  assert.equal(normalizeProviderTextField("  a grounded line  "), "a grounded line");
  assert.equal(normalizeProviderTextField("   "), null);
  assert.equal(normalizeProviderTextField(42), null);
  assert.equal(normalizeProviderTextField({ caption: "wrong field" }), null);
  assert.equal(normalizeProviderTextField(null), null);
});
