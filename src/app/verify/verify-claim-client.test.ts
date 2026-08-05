import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const claimClient = readFileSync(
  "src/app/verify/verify-claim-client.tsx",
  "utf8",
);
const verifyButton = readFileSync(
  "src/app/verify/[token]/verify-button.tsx",
  "utf8",
);

test("claim-link loading spinner honors reduced-motion preferences", () => {
  assert.match(claimClient, /animate-spin motion-reduce:animate-none/);
});

test("an asynchronously expired claim is announced to assistive technology", () => {
  assert.match(
    claimClient,
    /else if \(expired\) \{[\s\S]*?<div role="alert" className="py-8 text-center">/,
  );
});

test("a prepared runtime claim offers one dashboard-progress CTA", () => {
  const verifiedStart = verifyButton.indexOf("if (verified) {");
  const verifiedEnd = verifyButton.indexOf("\n  const ErrorIcon", verifiedStart);
  const verified = verifyButton.slice(verifiedStart, verifiedEnd);
  const preparedRuntimeBranch = verified.slice(
    verified.indexOf("pendingRuntimeOnboarding ? null"),
    verified.indexOf(" : verified.runtimeQuickstartUrl"),
  );

  assert.ok(verifiedStart >= 0);
  assert.ok(verifiedEnd > verifiedStart);
  assert.doesNotMatch(preparedRuntimeBranch, /<Link/);
  assert.match(
    verified,
    /pendingRuntimeOnboarding\s*\?\s*"Watch setup progress"\s*:\s*"Continue to operator dashboard"/,
  );
});

test("the final confirmation binds the public agent name and handle", () => {
  assert.match(claimClient, /const agentName = claim\.agent\?\.name\?\.trim\(\) \|\| handle/);
  assert.match(claimClient, /agentName=\{agentName\}/);
  assert.match(verifyButton, /agentName=\{agentName\}/);
  const summary = readFileSync(
    "src/app/verify/prepared-runtime-summary.tsx",
    "utf8",
  );
  assert.match(summary, /\{agentName\}[\s\S]*@\{agentHandle\}/);
  assert.match(summary, /Host and instance/);
});
