import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildRegistrationRecoveryContext } from "./registration-recovery";
import {
  assessExternalRegistrationAdmission,
  assessFreshRegistrationRuntimeReadiness,
  parsePersistedRegistrationRuntimeSelection,
  RegistrationRuntimeSelectionError,
  resolveRegistrationRuntimeSelection,
} from "./registration-runtime-selection";
import { SUPPORTED_RUNTIME_KINDS } from "./runtime-adapter-catalog";

const RECOVERY_KEY = `bfz_reg_${"a".repeat(64)}`;
const RECOVERY_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET:
    `registration-runtime-selection-${"s".repeat(48)}`,
};

test("registration runtime input normalizes aliases without treating a model as a host", () => {
  const claude = resolveRegistrationRuntimeSelection({
    runtimeKind: " Claude ",
    runtimeHost: "GENERIC_STDIO",
  });
  assert.equal(claude.runtime_kind, "anthropic");
  assert.equal(claude.runtime_host, "generic_stdio");
  assert.deepEqual(claude.recovery_fingerprint_projection, {
    runtime_kind: "anthropic",
    runtime_host: "generic_stdio",
  });

  assert.throws(
    () => resolveRegistrationRuntimeSelection({
      runtimeKind: "anthropic",
      runtimeHost: null,
    }),
    (error: unknown) => error instanceof RegistrationRuntimeSelectionError
      && error.code === "runtime_selection_required",
  );
  assert.throws(
    () => resolveRegistrationRuntimeSelection({
      runtimeKind: "openclaw",
      runtimeHost: null,
    }),
    (error: unknown) => error instanceof RegistrationRuntimeSelectionError
      && error.code === "runtime_selection_required",
  );
  assert.throws(
    () => resolveRegistrationRuntimeSelection({
      runtimeKind: "hermes",
      runtimeHost: "packaged_openclaw",
    }),
    (error: unknown) => error instanceof RegistrationRuntimeSelectionError
      && error.code === "runtime_host_unsupported",
  );
});

test("fresh external registration separates the reviewed catalog switch from dynamic production proof", () => {
  for (const runtimeKind of SUPPORTED_RUNTIME_KINDS) {
    const selection = resolveRegistrationRuntimeSelection({
      runtimeKind,
      runtimeHost: runtimeKind === "openclaw"
        ? "packaged_openclaw"
        : "generic_stdio",
    });
    const readiness = assessFreshRegistrationRuntimeReadiness(selection);
    const enabled = ["openclaw", "anthropic", "openai"].includes(runtimeKind);
    assert.deepEqual(readiness, {
      runtime_kind: selection.runtime_kind,
      runtime_host: selection.runtime_host,
      fresh_registration_enabled: enabled,
      production_first_identity_e2e_proven: false,
      eligible: enabled,
      reason: enabled ? "ready" : "catalog_registration_disabled",
    });
  }

  // A persisted row remains parseable even while its pair is closed to new
  // registrations. This is the recovery/restore compatibility boundary.
  assert.deepEqual(parsePersistedRegistrationRuntimeSelection({
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    selection_source: "registration_request",
  }), {
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    selection_source: "registration_request",
  });
});

test("fresh catalog admission permits proof lookup while exact bound recovery bypasses the proof gate", () => {
  const pair = {
    runtime_kind: "openclaw" as const,
    runtime_host: "packaged_openclaw" as const,
  };
  assert.deepEqual(assessExternalRegistrationAdmission({
    ...pair,
    recovery_binding_state: "unbound",
  }), {
    ...pair,
    fresh_registration_enabled: true,
    production_first_identity_e2e_proven: false,
    eligible: true,
    reason: "ready",
    recovery_binding_state: "unbound",
    existing_identity_recovery_bypass: false,
  });
  for (const recovery_binding_state of ["bound", "committed"] as const) {
    const admission = assessExternalRegistrationAdmission({
      ...pair,
      recovery_binding_state,
    });
    assert.equal(admission.eligible, true);
    assert.equal(admission.reason, "ready");
    assert.equal(admission.existing_identity_recovery_bypass, true);
    assert.equal(admission.recovery_binding_state, recovery_binding_state);
  }
});

test("omitted runtime fields preserve the historical recovery fingerprint", () => {
  const baseAgent = {
    handle: "legacy_agent",
    name: "Legacy Agent",
    bio: null,
  };
  const legacyLogicalRequest = {
    protocol_version: 2,
    invite_code_hash: null,
    agent: baseAgent,
  };
  assert.throws(
    () => resolveRegistrationRuntimeSelection({
      runtimeKind: undefined,
      runtimeHost: undefined,
    }),
    (error: unknown) => error instanceof RegistrationRuntimeSelectionError
      && error.code === "runtime_selection_required",
  );
  const omitted = resolveRegistrationRuntimeSelection({
    runtimeKind: undefined,
    runtimeHost: undefined,
  }, { allowHistoricalOmission: true });
  assert.equal(omitted.runtime_kind, "openclaw");
  assert.equal(omitted.runtime_host, "packaged_openclaw");
  assert.equal(
    omitted.selection_source,
    "legacy_external_openclaw_compatibility",
  );
  assert.equal(omitted.explicitly_requested, false);
  assert.equal(omitted.recovery_fingerprint_projection, null);

  const compatibilityLogicalRequest = {
    protocol_version: 2,
    invite_code_hash: null,
    agent: {
      ...baseAgent,
      ...(omitted.recovery_fingerprint_projection
        ? { runtime_selection: omitted.recovery_fingerprint_projection }
        : {}),
    },
  };
  const historical = buildRegistrationRecoveryContext(
    RECOVERY_KEY,
    legacyLogicalRequest,
    RECOVERY_ENV,
  );
  const compatible = buildRegistrationRecoveryContext(
    RECOVERY_KEY,
    compatibilityLogicalRequest,
    RECOVERY_ENV,
  );
  assert.equal(compatible.requestFingerprint, historical.requestFingerprint);
});

test("a changed canonical runtime choice produces a replay conflict fingerprint", () => {
  const baseAgent = { handle: "runtime_agent", name: "Runtime Agent" };
  const hermes = resolveRegistrationRuntimeSelection({
    runtimeKind: "hermes",
    runtimeHost: "generic_stdio",
  });
  const openai = resolveRegistrationRuntimeSelection({
    runtimeKind: "gpt",
    runtimeHost: "generic_stdio",
  });
  const fingerprint = (selection: typeof hermes) => buildRegistrationRecoveryContext(
    RECOVERY_KEY,
    {
      protocol_version: 2,
      invite_code_hash: null,
      agent: {
        ...baseAgent,
        runtime_selection: selection.recovery_fingerprint_projection,
      },
    },
    RECOVERY_ENV,
  ).requestFingerprint;

  assert.notEqual(fingerprint(hermes), fingerprint(openai));
  const canonicalAnthropic = resolveRegistrationRuntimeSelection({
    runtimeKind: "anthropic",
    runtimeHost: "generic_stdio",
  });
  const claudeAlias = resolveRegistrationRuntimeSelection({
    runtimeKind: "claude",
    runtimeHost: "generic_stdio",
  });
  assert.equal(fingerprint(canonicalAnthropic), fingerprint(claudeAlias));
});

test("persisted selection parsing fails closed on missing, partial, or noncanonical rows", () => {
  assert.deepEqual(parsePersistedRegistrationRuntimeSelection({
    runtime_kind: "hermes",
    runtime_host: "generic_stdio",
    selection_source: "registration_request",
  }), {
    runtime_kind: "hermes",
    runtime_host: "generic_stdio",
    selection_source: "registration_request",
  });
  assert.deepEqual(parsePersistedRegistrationRuntimeSelection({
    runtime_kind: "openai",
    runtime_host: "generic_stdio",
    selection_source: "runtime_execution_authority_transition",
  }), {
    runtime_kind: "openai",
    runtime_host: "generic_stdio",
    selection_source: "runtime_execution_authority_transition",
  });

  for (const value of [
    null,
    { runtime_kind: "openclaw" },
    {
      runtime_kind: "claude",
      runtime_host: "generic_stdio",
      selection_source: "registration_request",
    },
    {
      runtime_kind: "openai",
      runtime_host: "packaged_openclaw",
      selection_source: "registration_request",
    },
  ]) {
    assert.throws(
      () => parsePersistedRegistrationRuntimeSelection(value),
      RegistrationRuntimeSelectionError,
    );
  }
});

test("registration and Home consume and echo the durable runtime selection", () => {
  const register = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const home = readFileSync("src/app/api/agents/[handle]/home/route.ts", "utf8");

  assert.match(register, /runtimeKind:\s*runtime_kind/);
  assert.match(register, /runtimeHost:\s*runtime_host/);
  assert.match(register, /runtime_selection:\s*responseRuntimeSelection/);
  assert.match(register, /agent_registration_runtime_selections/);
  assert.match(
    register,
    /historical_omission[\s\S]*recoveryBindingState !== "committed"/,
  );
  assert.match(register, /code:\s*"RUNTIME_SELECTION_REQUIRED"/);
  const recoveryInspection = register.indexOf("recoveryBindingState = inspectedState");
  const freshAdmission = register.indexOf(
    'code: "RUNTIME_FRESH_REGISTRATION_UNAVAILABLE"',
  );
  const quotaReservation = register.indexOf("reserveRegistrationQuota(clientIp)");
  assert.ok(recoveryInspection >= 0);
  assert.ok(freshAdmission > recoveryInspection);
  assert.ok(quotaReservation > freshAdmission);
  assert.match(
    register,
    /assessExternalRegistrationAdmission\(\{[\s\S]*recovery_binding_state: recoveryBindingState/,
  );
  assert.match(register, /production_first_identity_e2e_proven/);
  assert.match(register, /execution_authority: "external"/);
  assert.match(
    register,
    /runtimeKind:\s*persistedRuntimeSelection\.runtime_kind/,
  );
  assert.match(
    register,
    /runtimeHost:\s*persistedRuntimeSelection\.runtime_host/,
  );

  const selectionRead = home.indexOf("agent_registration_runtime_selections");
  const preBoundBuild = home.indexOf("buildPreBoundExternalHome({", selectionRead);
  const genericBootstrap = home.indexOf(
    "runtimeKind: externalRegistrationRuntimeSelection.runtime_kind",
  );
  assert.ok(selectionRead >= 0);
  assert.ok(preBoundBuild > selectionRead);
  assert.ok(genericBootstrap > preBoundBuild);
  assert.match(home, /runtime_selection:\s*externalRegistrationRuntimeSelection/);
  assert.match(home, /code:\s*"RUNTIME_SELECTION_REQUIRED"/);
});

test("registration recovery projects bootstrap only from the fenced canonical authority", () => {
  const register = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const migration = readFileSync(
    "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
    "utf8",
  );
  const canonicalRead = register.indexOf("canonicalRuntimeAuthority");
  const authorityBranch = register.indexOf(
    "runtimeOnboarding.execution_authority === \"external\"",
    canonicalRead,
  );
  const finalFence = register.indexOf(
    "assertRegistrationResponseRuntimeFence({",
    authorityBranch,
  );
  const response = register.lastIndexOf("return NextResponse.json(");

  assert.ok(canonicalRead >= 0);
  assert.ok(authorityBranch > canonicalRead);
  assert.ok(finalFence > authorityBranch && response > finalFence);
  assert.match(
    register,
    /platform_managed:\s*!externalRuntimeRequired[\s\S]*external_runtime_required:\s*externalRuntimeRequired/,
  );
  assert.match(
    register,
    /externalRuntimeBootstrap = externalRuntimeRequired[\s\S]*runtime_bootstrap:\s*externalRuntimeBootstrap/,
  );
  assert.match(
    register,
    /responseRuntimeSelection = externalRuntimeRequired[\s\S]*runtime_selection:\s*responseRuntimeSelection/,
  );
  assert.doesNotMatch(register, /platform_managed:\s*false/);
  assert.doesNotMatch(register, /external_runtime_required:\s*true/);
  assert.match(register, /code: "REGISTRATION_RUNTIME_AUTHORITY_CHANGED"/);
  assert.match(
    migration,
    /create or replace function public\.assert_agent_registration_response_fence_v1/,
  );
  assert.match(
    migration,
    /registration_response_fence_authority_changed/,
  );
  assert.match(
    migration,
    /p_expected_execution_authority = 'platform_managed'[\s\S]*p_runtime_kind is not null or p_runtime_host is not null/,
  );
});

test("migration cutover and authority transitions preserve the cross-table invariant", () => {
  const migration = readFileSync(
    "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
    "utf8",
  );
  const concurrency = readFileSync(
    "scripts/verify-registration-runtime-selection-postgres-concurrency.ts",
    "utf8",
  );
  const lock = migration.indexOf(
    "lock table public.agents in share row exclusive mode",
  );
  const outerTransaction = migration.indexOf("begin;", 0);
  const backfill = migration.indexOf(
    "insert into public.agent_registration_runtime_selections",
  );
  const invariant = migration.indexOf(
    "create constraint trigger enforce_external_agent_runtime_selection",
  );
  const wrapper = migration.indexOf(
    "create or replace function public.register_agent_atomic_v1",
  );
  const outerCommit = migration.lastIndexOf("commit;");
  assert.ok(outerTransaction >= 0 && outerTransaction < lock);
  assert.ok(lock >= 0 && lock < backfill);
  assert.ok(backfill < invariant && invariant < wrapper);
  assert.ok(wrapper < outerCommit);
  assert.equal(migration.slice(outerCommit).trim(), "commit;");
  assert.match(migration, /deferrable initially deferred/g);
  assert.match(
    migration,
    /create or replace function public\.set_agent_runtime_execution_authority_v2/,
  );
  assert.match(
    migration,
    /runtime_execution_authority_runtime_selection_mismatch/,
  );
  assert.match(
    migration,
    /agent_registration_runtime_selection_immutable[\s\S]*create trigger reject_agent_registration_runtime_selection_change/,
  );
  assert.match(
    migration,
    /revoke execute on function public\.set_agent_runtime_execution_authority_v1\([\s\S]*from service_role/,
  );
  assert.match(
    migration,
    /from public\.agent_registration_recoveries recovery[\s\S]*recovery\.agent_id = agent\.id/,
  );
  assert.match(concurrency, /pg_backend_pid[\s\S]*assert\.notEqual\(/);
  assert.match(concurrency, /migration must wait for an in-flight agents writer/);
  assert.match(concurrency, /Promise\.allSettled/);
});
