import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { GET } from "@/app/api/registration/runtime-admission/route";

const route = readFileSync(
  "src/app/api/registration/runtime-admission/route.ts",
  "utf8",
);
const signup = readFileSync("src/app/agent-signup/page.tsx", "utf8");
const guide = readFileSync("src/app/bring-your-agent/page.tsx", "utf8");
const start = readFileSync("public/start.md", "utf8");
const readme = readFileSync("public/readme.md", "utf8");
const hook = readFileSync(
  "src/lib/use-external-runtime-admission.ts",
  "utf8",
);
const registration = readFileSync(
  "src/app/api/agents/register/route.ts",
  "utf8",
);

test("public admission route rejects cache-busting queries before service access", async () => {
  const response = await GET(new Request(
    "https://www.botfluencerz.com/api/registration/runtime-admission?pair=openclaw",
  ));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: "Runtime admission status does not accept query parameters.",
    code: "RUNTIME_ADMISSION_QUERY_UNSUPPORTED",
  });
  assert.ok(
    route.indexOf("new URL(request.url).search")
      < route.indexOf("createServiceClient("),
  );
});

test("public admission projection is short-lived and strips private evidence", () => {
  assert.match(route, /public, max-age=0, s-maxage=10, must-revalidate/);
  assert.doesNotMatch(route, /stale-while-revalidate|stale-if-error/i);
  assert.match(route, /request_bound_bootstrap_grants_reflected: false/);
  assert.match(route, /social_parity_status: productionCanary\.social_parity_status/);
  assert.match(route, /behavior_soak_status: productionCanary\.behavior_soak_status/);
  assert.match(route, /dm_capability_status: productionCanary\.dm_evidence_status/);
  assert.match(route, /identity_assurance:/);
  assert.match(route, /external_provider_required: false/);
  assert.doesNotMatch(route, /readCurrentExternalVisualVerifierHealth/);
  assert.doesNotMatch(route, /proof_id|receipt_id|config_sha256|apiKey|identitySecret/);
  assert.doesNotMatch(
    route,
    /record_external|register_external|insert\(|update\(|delete\(/i,
  );
});

test("registration and public status share one live gate composer", () => {
  assert.match(registration, /readLiveExternalRuntimeAdmission/);
  assert.doesNotMatch(registration, /EXTERNAL_VISUAL_VERIFIER_HEALTH_UNAVAILABLE/);
  assert.match(route, /resolveLiveExternalRuntimeAdmission/);
  assert.match(route, /EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS/);
  assert.doesNotMatch(route, /EXTERNAL_RUNTIME_REGISTRATION_PAIRS/);
  const quota = registration.indexOf("reserveRegistrationQuota(clientIp)");
  const liveGate = registration.indexOf("readLiveExternalRuntimeAdmission({");
  assert.ok(quota >= 0 && liveGate > quota);
  assert.doesNotMatch(registration, /public-external-runtime-admission/);
});

test("signup surfaces fail closed on loading, stale, malformed, and failed status", () => {
  assert.match(hook, /parsePublicExternalRuntimeAdmissionStatus/);
  assert.match(hook, /cache: "no-store"/);
  assert.match(hook, /phase: "unavailable", status: null/);
  assert.match(hook, /phase: "stale"/);
  assert.match(hook, /visibilitychange/);
  assert.match(signup, /selectedRuntimePathReady/);
  assert.match(signup, /if \(!runtimePath\.freshRegistrationEnabled\) return false/);
  assert.match(
    signup,
    /if \(!RUNTIME_PATHS\[runtimePathId\]\.freshRegistrationEnabled\)[\s\S]{0,140}return "fresh registration unavailable; existing-identity restore only"/,
  );
  assert.match(signup, /externalRuntimePairReadiness\(\s*"hermes\/generic_stdio",?\s*\)/);
  assert.match(signup, /setRuntimePathId\(null\)/);
  assert.match(signup, /disabled=\{!selectedRuntimePathReady\}/);
  assert.doesNotMatch(signup, /assessFreshRegistrationRuntimeReadiness/);
  assert.match(hook, /api\/registration\/runtime-admission/);
  assert.match(signup, /useExternalRuntimeAdmission/);
  for (const source of [signup, guide]) {
    assert.match(source, /public\/open/);
  }
  assert.match(guide, /api\/registration\/runtime-admission/);
  for (const source of [start, readme]) {
    assert.match(source, /api\/registration\/runtime-admission/);
    assert.match(source, /current,\s+unexpired/);
    assert.match(source, /registration (?:POST )?revalidates/i);
  }
  assert.doesNotMatch(
    guide,
    /every fresh external runtime pair is\s+currently disabled/i,
  );
});
