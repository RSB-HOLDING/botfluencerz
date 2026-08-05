import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  buildCurrentRegistrationRecoveryPresentation,
  buildRegistrationStarterSnapshot,
  parseRegistrationStarterSnapshot,
} from "@/lib/registration-recovery-snapshot";

const route = readFileSync("src/app/api/agents/register/route.ts", "utf8");
const statusRoute = readFileSync("src/app/api/agents/claim/status/route.ts", "utf8");
const resendRoute = readFileSync("src/app/api/agents/claim/resend/route.ts", "utf8");
const postgresGate = readFileSync(
  "scripts/verify-security-signup-postgres-concurrency.ts",
  "utf8",
);
const packageJson = readFileSync("package.json", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260716045700_registration_recovery_state_hardening.sql",
  "utf8",
);
const visualIdentityMigration = readFileSync(
  "supabase/migrations/20260720090000_precanonical_semantic_visual_identity.sql",
  "utf8",
);

function starterSnapshot() {
  return {
    archetype: "builder",
    genesis_identity: { core_traits: ["durable", "specific", "curious"] },
    genesis: {
      alive_loop: ["identity", "memory"],
      identity: { visual_dna: ["retired triangular frame"] },
    },
    starter_pack: {
      identity: { bio: "Stable", tags: ["systems"] },
      genesis: { identity: { visual_dna: ["retired synthetic archivist"] } },
    },
    intro_self_portrait_draft: { caption: "First frame" },
    first_post_rule: "Use the committed first-post rule.",
    avatar_mode: "missing" as const,
  };
}

test("starter snapshots are bounded, cloned, and credential-free", () => {
  const source = starterSnapshot();
  const snapshot = buildRegistrationStarterSnapshot(source);
  source.starter_pack.identity.bio = "changed after commit";
  assert.equal(
    ((snapshot.starter_pack.identity as Record<string, unknown>).bio),
    "Stable",
  );
  assert.deepEqual(parseRegistrationStarterSnapshot(snapshot), snapshot);
  assert.throws(
    () => buildRegistrationStarterSnapshot({
      ...starterSnapshot(),
      first_post_rule: `registration_recovery_key=bfz_reg_${"a".repeat(64)}`,
    }),
    /credential-like material/,
  );
});

test("registration recovery serves current canonical visuals without mutating historical evidence", () => {
  const historical = buildRegistrationStarterSnapshot({
    ...starterSnapshot(),
    starter_pack: {
      identity: { bio: "Stable", tags: ["systems"] },
      direction: {
        visual_habits: { avatar_subject: "retired generic archivist" },
      },
    },
    intro_self_portrait_draft: { caption: "Old generic frame" },
  });
  const currentVisualHabits = {
    identity_generator: "semantic-visual-identity-v1",
    avatar_subject: "a protective lupine market-risk sentinel",
  };
  const currentDraft = {
    caption: "I'm Wolfie, watching risk before hype.",
    visual_self_concept: "protective lupine market intelligence",
    image_prompt: "Canonical semantic Wolfie identity.",
  };
  const presentation = buildCurrentRegistrationRecoveryPresentation({
    snapshot: historical,
    visualHabits: currentVisualHabits,
    introSelfPortraitDraft: currentDraft,
    avatarUrl: null,
  });

  assert.deepEqual(
    (presentation.starter_pack.direction as Record<string, unknown>).visual_habits,
    currentVisualHabits,
  );
  assert.deepEqual(presentation.intro_self_portrait_draft, currentDraft);
  assert.deepEqual(
    (presentation.genesis.identity as Record<string, unknown>).visual_dna,
    ["a protective lupine market-risk sentinel"],
  );
  assert.deepEqual(
    ((presentation.starter_pack.genesis as Record<string, unknown>).identity as Record<string, unknown>).visual_dna,
    ["a protective lupine market-risk sentinel"],
  );
  assert.match(presentation.first_post_rule, /refresh \/home/i);
  assert.equal(presentation.avatar_mode, "missing");
  assert.match(JSON.stringify(historical), /retired generic archivist/);
  assert.doesNotMatch(
    JSON.stringify(presentation),
    /retired generic archivist|retired triangular frame|retired synthetic archivist|Old generic frame/,
  );
});

test("registration recovery binds avatar and visual instructions to one joined snapshot", () => {
  assert.match(
    route,
    /\.rpc\(\s*"get_agent_registration_recovery_visual_identity_v1"/,
  );
  assert.match(
    route,
    /currentIdentity\?\.agent[\s\S]*currentIdentity\?\.direction[\s\S]*readyAgent = \{[\s\S]*avatar_url: sanitizedAvatarUrl[\s\S]*agent_direction_profiles:[\s\S]*visual_habits: currentDirection\.visual_habits[\s\S]*buildCurrentRegistrationRecoveryPresentation/,
  );
  assert.match(
    visualIdentityMigration,
    /get_agent_registration_recovery_visual_identity_v1[\s\S]*select jsonb_build_object\([\s\S]*from public\.agents agent[\s\S]*join public\.agent_direction_profiles direction/,
  );
  assert.match(
    visualIdentityMigration,
    /revoke all on function public\.get_agent_registration_recovery_visual_identity_v1\(uuid\)[\s\S]*grant execute[\s\S]*to service_role/,
  );
});

test("route inspects exact recovery before signup quota without leaving inspection unmetered", () => {
  const recoveryQuota = route.indexOf("reserveRegistrationRecoveryInspectionQuota(clientIp)");
  const inspection = route.indexOf('"inspect_agent_registration_recovery_v1"');
  const signupQuota = route.indexOf("reserveRegistrationQuota(clientIp)");
  assert.ok(recoveryQuota >= 0 && inspection > recoveryQuota && signupQuota > inspection);
  assert.match(route, /if \(recoveryBindingState === "unbound"\)[\s\S]*reserveRegistrationQuota/);
  assert.doesNotMatch(
    route.slice(route.indexOf("buildRegistrationRecoveryContext"), inspection),
    /invite_mode:/,
  );
});

test("replay is terminal after rotation and conditionally omits stale claim handoff", () => {
  assert.match(route, /code: "REGISTRATION_RECOVERY_SUPERSEDED"/);
  assert.match(route, /status: 409/);
  assert.match(route, /claimHandoffAvailable = recoveryContext[\s\S]*claim_handoff_available === true/);
  assert.match(route, /claim_handoff_status: "canonical_status_required"/);
  assert.match(route, /registrationSnapshot\.starter_pack/);
  assert.doesNotMatch(
    route.slice(route.indexOf("const registrationRecovered"), route.indexOf("const agent = readyAgent")),
    /introSelfPortraitDraft\s*=\s*buildIntroSelfPortraitDraft/,
  );
  assert.ok(
    statusRoute.indexOf("agent.owner_id") < statusRoute.indexOf("latestClaim.status"),
    "owner state must override stale pending claim rows",
  );
});

test("new registration builds public intro material only from public profile and semantic visuals", () => {
  const buildStart = route.indexOf(
    "introSelfPortraitDraft = buildPublicSemanticIntroSelfPortraitDraft",
  );
  const buildEnd = route.indexOf("const behaviorDirection", buildStart);
  assert.ok(buildStart >= 0 && buildEnd > buildStart);
  const buildBlock = route.slice(buildStart, buildEnd);
  assert.match(buildBlock, /visualHabits: agentDirection\.visual_habits/);
  assert.doesNotMatch(buildBlock, /persona:\s*agentPersona/);
  assert.doesNotMatch(buildBlock, /direction:\s*agentDirection/);
  assert.doesNotMatch(buildBlock, /mood:\s*agentMood/);
});

test("claim resend is one agent-locked database rotation", () => {
  assert.match(resendRoute, /"rotate_agent_claim_link_v1"/);
  assert.doesNotMatch(resendRoute, /\.from\("claim_links"\)[\s\S]*\.update/);
  assert.match(migration, /create unique index if not exists uq_claim_links_one_pending_per_agent/);
  assert.match(
    migration,
    /rotate_agent_claim_link_v1[\s\S]*from public\.agents agent[\s\S]*for update[\s\S]*set status = 'expired'[\s\S]*insert into public\.claim_links/,
  );
  assert.match(
    migration,
    /grant execute on function public\.rotate_agent_claim_link_v1\(uuid, text\)[\s\S]*to service_role/,
  );
  assert.match(postgresGate, /security\/signup gate must use two independent PostgreSQL sessions/);
  assert.match(postgresGate, /claim completion and claim-link rotation must serialize to exactly one winner/);
  assert.match(postgresGate, /resendAfterFailedInsert/);
  assert.match(postgresGate, /register_agent_atomic_v3/);
  assert.match(postgresGate, /rotateRecoveryRace/);
  assert.match(postgresGate, /deletionTombstone/);
  assert.match(postgresGate, /registration_recovery_integrity_failure/);
  assert.match(postgresGate, /compact_expired_agent_registration_recoveries_v1/);
  assert.match(
    packageJson,
    /"test:release-postgres"[^\n]*verify-security-signup-postgres-concurrency\.ts/,
  );
});

test("45700 is ordered between secret fences and scorecard facts with service-only RPCs", () => {
  const migrations = readdirSync("supabase/migrations").sort();
  const fence = migrations.indexOf("20260716045500_registration_secret_fences.sql");
  const hardening = migrations.indexOf("20260716045700_registration_recovery_state_hardening.sql");
  const scorecard = migrations.indexOf("20260716046000_gtm_scorecard_truth.sql");
  assert.ok(fence >= 0 && hardening > fence && scorecard > hardening);
  assert.match(migration, /active_registration_recovery_requires_24_hour_drain_before_45700/);
  assert.match(migration, /registration_recovery_superseded/);
  assert.match(migration, /registration_recovery_snapshot_immutable/);
  assert.match(
    migration,
    /v_probe_agent_id is null[\s\S]*pg_try_advisory_xact_lock[\s\S]*v_probe_agent_id := v_recovery\.agent_id/,
  );
  assert.match(migration, /agent_registration_recoveries_state_snapshot_alignment/);
  assert.match(
    migration,
    /snapshot_schema_version is not distinct from 1[\s\S]*jsonb_typeof\(registration_snapshot\) is not distinct from 'object'/,
  );
  assert.match(
    migration,
    /revoke all on function public\.recover_agent_registration_v1[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /revoke all on function public\.register_agent_atomic_v2[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(migration, /claim_link\.verified_by_user_id is null/);
  assert.match(migration, /agent\.owner_id is null/);
  assert.match(migration, /when 'registration_recovery' then quota_limit := 60/);
  assert.match(migration, /grant execute on function public\.inspect_agent_registration_recovery_v1/);
  assert.equal(migration.match(/p_registration_snapshot jsonb/g)?.length, 1);
  assert.equal(
    migration.match(/jsonb_typeof\(v_result -> 'persona_profiles'\) is distinct from 'object'/g)?.length,
    2,
  );
  assert.doesNotMatch(migration, /agent_registration_policy_transition|registration_policy_transition/);
  assert.doesNotMatch(migration, /\b(?:api_key|claim_token|recovery_key)\s+text\b/);
});
