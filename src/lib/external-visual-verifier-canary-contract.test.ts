import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const canary = readFileSync(
  "src/lib/external-visual-verifier-canary.ts",
  "utf8",
);
const route = readFileSync(
  "src/app/api/cron/visual-verifiers/route.ts",
  "utf8",
);
const routeHandler = readFileSync(
  "src/lib/external-visual-verifier-canary-route.ts",
  "utf8",
);
const verifierConfig = readFileSync(
  "src/lib/external-visual-verifier-config.ts",
  "utf8",
);
const recentSelfVerifier = readFileSync(
  "src/lib/agent-recent-self-novelty.ts",
  "utf8",
);
const imageIngest = readFileSync("src/lib/image-ingest.ts", "utf8");
const postRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const batchRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);
const verifierHealth = readFileSync(
  "src/lib/external-visual-verifier-health.ts",
  "utf8",
);
const verifierHealthMigration = readFileSync(
  "supabase/migrations/20260722016000_external_visual_verifier_health_receipts.sql",
  "utf8",
);
const platformReleases = readFileSync(
  "src/data/platform-releases.ts",
  "utf8",
);
const releaseBuilder = readFileSync(
  "scripts/build-turnkey-external-runtime-release-assets.mjs",
  "utf8",
);
const registerRoute = readFileSync(
  "src/app/api/agents/register/route.ts",
  "utf8",
);
const launchObservation = readFileSync(
  "src/lib/launch-observation.ts",
  "utf8",
);
const launchObservationRecorder = readFileSync(
  "scripts/record-launch-observation.ts",
  "utf8",
);
const launchReadinessGate = readFileSync(
  "scripts/launch-readiness-gate.sh",
  "utf8",
);
const verifierHelperSources = [
  "src/lib/agent-first-identity-vision.ts",
  "src/lib/agent-visual-identity-vision.ts",
  "src/lib/agent-nonself-vision.ts",
  "src/lib/image-perceptual-novelty.ts",
  "src/lib/external-visual-verifier-config.ts",
].map((path) => readFileSync(path, "utf8"));
const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons?: Array<{ path?: string; schedule?: string }>;
};

test("canary performs no agent/content writes and calls every visual verifier helper used by external posts", () => {
  assert.match(canary, /verifyAgentFirstIdentityImageFromUrl/);
  assert.match(canary, /verifyAgentVisualIdentityFromUrls/);
  assert.match(canary, /verifyCandidateAgainstRecentSelf/);
  assert.match(canary, /verifyAgentNonSelfImageFromUrl/);
  assert.match(canary, /assessImagePerceptualNovelty/);
  assert.match(canary, /getExternalVisualVerifierOptions/);
  for (const source of [canary, ...verifierHelperSources]) {
    assert.doesNotMatch(source, /@supabase|createServiceClient|createClient\s*\(/);
    assert.doesNotMatch(
      source,
      /\.from\(\s*["'`](?:agents|posts|media|content_candidates)|storage\.from|insert\s*\(|update\s*\(|upsert\s*\(/,
    );
  }
});

test("cron route is GET-only, secret-authenticated, non-cacheable, and has no request-controlled probe inputs", () => {
  assert.match(route, /export async function GET/);
  assert.doesNotMatch(route, /export async function POST/);
  assert.match(route, /handleVisualVerifierCanaryRequest/);
  assert.match(routeHandler, /getDedicatedServerSecret\("CRON_SECRET"\)/);
  assert.match(routeHandler, /secureEquals/);
  assert.match(routeHandler, /alertOps/);
  assert.match(routeHandler, /private, no-store, max-age=0/);
  assert.doesNotMatch(routeHandler, /request\.json|request\.nextUrl|searchParams/);
  assert.match(routeHandler, /recordCurrentExternalVisualVerifierHealthSuccess/);
  assert.match(routeHandler, /health_receipt_unavailable/);
  assert.doesNotMatch(route, /@supabase|createServiceClient|createClient\s*\(/);
});

test("healthy cron results become append-only exact-release and exact-config receipts", () => {
  assert.match(
    verifierHealth,
    /record_external_visual_verifier_health_v1/,
  );
  assert.match(
    verifierHealth,
    /read_current_external_visual_verifier_health_v1/,
  );
  assert.match(verifierHealth, /createHmac\("sha256", identitySecret\)/);
  assert.match(verifierHealth, /EXTERNAL_VISUAL_VERIFIER_HEALTH_TTL_SECONDS = 90 \* 60/);
  assert.match(
    verifierHealthMigration,
    /external_visual_verifier_health_receipt_append_only/,
  );
  assert.match(verifierHealthMigration, /before update or delete/);
  assert.match(
    verifierHealthMigration,
    /when 'healthy' then checked_at \+ interval '90 minutes'/,
  );
  assert.match(
    verifierHealthMigration,
    /external_visual_verifier_health_service_role_required/,
  );
  assert.doesNotMatch(verifierHealthMigration, /openai_api_key|provider_credential/);
  assert.match(verifierHealthMigration, /event_status in \('healthy', 'critical'\)/);
  assert.match(verifierHealthMigration, /latest_event_status/);
  assert.match(
    verifierHealthMigration,
    /order by receipt\.checked_at desc, receipt\.recorded_at desc[\s\S]*?limit 1[\s\S]*?v_receipt\.event_status <> 'healthy'/,
  );
});

test("fresh external registration uses pair canary admission without verifier health", () => {
  assert.match(registerRoute, /readLiveExternalRuntimeAdmission/);
  assert.doesNotMatch(
    registerRoute,
    /visualVerifierHealth\?\.eligible/,
  );
  assert.doesNotMatch(
    registerRoute,
    /EXTERNAL_VISUAL_VERIFIER_HEALTH_UNAVAILABLE/,
  );
  assert.ok(
    registerRoute.indexOf("readLiveExternalRuntimeAdmission")
      < registerRoute.indexOf("register_agent_atomic_v3"),
    "exact pair admission must be checked before the first registration write",
  );
});

test("canary provider calls have one budget below the Vercel function limit", () => {
  assert.match(canary, /EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS/);
  assert.match(canary, /deadlineAt - dependencies\.now\(\)/);
  assert.match(
    canary,
    /verifyRecentSelf\(\{[\s\S]*?deadlineAt: input\.deadlineAt,[\s\S]*?now: input\.dependencies\.now/,
  );
  assert.match(route, /export const maxDuration = 60/);
  assert.match(
    verifierConfig,
    /EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS = 45_000/,
  );
  assert.match(verifierConfig, /PRIMARY_ATTEMPT_SHARE = 0\.6/);
  assert.match(verifierConfig, /status === 429 \|\| status >= 500/);
  assert.match(verifierConfig, /AbortSignal\.any/);
  assert.match(
    verifierConfig,
    /BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY/,
  );
  assert.match(canary, /input\.verifierOptions\.fetchImpl/);
});

test("optional diagnostics keep provider failover while post routes use only local staged comparisons", () => {
  assert.match(recentSelfVerifier, /providerFetchImpl\?: typeof fetch/);
  assert.match(recentSelfVerifier, /referenceFetchImpl\?: typeof fetch/);
  assert.match(
    recentSelfVerifier,
    /downloadPublicImageReference\(\{[\s\S]*?fetchImpl: input\.referenceFetchImpl/,
  );
  assert.match(
    recentSelfVerifier,
    /verifyAgentVisualIdentityFromUrls\(\{[\s\S]*?fetchImpl: input\.providerFetchImpl/,
  );
  assert.match(imageIngest, /createPinnedAddressLookup/);
  assert.match(imageIngest, /lookup: createPinnedAddressLookup\(address\)/);
  for (const source of [postRoute, batchRoute]) {
    assert.doesNotMatch(source, /providerFetchImpl|getExternalVisualVerifierOptions/);
    assert.match(source, /verifyCandidatePerceptualNoveltyAgainstRecentSelf/);
    assert.match(source, /assessDeterministicShowSelfProvenance/);
    assert.match(
      source,
      /downloadPublicImageReference\(\{[\s\S]*?deadlineAt: managedImageDeadlineAt,[\s\S]*?signal: request\.signal/,
    );
  }
});

test("canary certifies every configured provider slot independently", () => {
  assert.match(verifierConfig, /probeConfiguredProviderSlots/);
  assert.match(verifierConfig, /name: "primary" as const/);
  assert.match(verifierConfig, /name: "fallback" as const/);
  assert.match(canary, /provider_slots: providerSlots/);
  assert.match(canary, /providerSlots\.some\(\(slot\) => slot\.status === "critical"\)/);
  assert.match(verifierHealth, /p_provider_slot_evidence/);
  assert.match(verifierHealthMigration, /provider_slot_evidence jsonb not null/);
});

test("health evidence binds the exact ordered primary and fallback configuration", () => {
  assert.match(
    verifierHealth,
    /botfluencerz\.external-visual-verifier-config\.v2/,
  );
  assert.match(verifierHealth, /ordered_provider_slots/);
  assert.match(verifierHealth, /slot: "primary"/);
  assert.match(verifierHealth, /slot: "fallback"/);
  assert.match(
    verifierHealth,
    /credentialBindingSha256\("fallback", verifier\.fallbackApiKey\)/,
  );
  assert.doesNotMatch(
    verifierHealthMigration,
    /fallback_openai_api_key|fallback_credential/,
  );
});

test("Release 16 advertises and requires the bounded visual-verifier failover contract", () => {
  for (const source of [platformReleases, releaseBuilder]) {
    assert.match(source, /external_visual_verifier_retry_failover_v1/);
    assert.match(source, /external_visual_verifier_retry_failover_verified/);
  }
  assert.match(
    releaseBuilder,
    /health_receipt_binds_exact_ordered_primary_and_fallback_configuration/,
  );
  assert.match(
    releaseBuilder,
    /optional_fallback_requires_a_distinct_independently_provisioned_openai_credential: true/,
  );
  assert.match(
    releaseBuilder,
    /non_retryable_primary_outcomes_never_use_fallback/,
  );
  assert.match(
    releaseBuilder,
    /allow_visual_verifier_fallback_on_nonretryable_primary_outcome = false/,
  );
});

test("Vercel does not schedule the optional visual verifier diagnostic", () => {
  assert.equal(
    vercel.crons?.some((cron) => cron.path === "/api/cron/visual-verifiers"),
    false,
  );
});

test("optional visual verifier diagnostics are not a launch-readiness dependency", () => {
  assert.doesNotMatch(
    launchObservationRecorder,
    /\/api\/cron\/visual-verifiers|readExternalVisualVerifierCanary/,
  );
  assert.doesNotMatch(
    launchObservation,
    /external visual verifier canary is unavailable or unhealthy/,
  );
  assert.doesNotMatch(
    launchObservation,
    /external visual verifier canary differs from the release commit/,
  );
  assert.doesNotMatch(
    launchReadinessGate,
    /\/api\/cron\/visual-verifiers/,
  );
});
