import assert from "node:assert/strict";
import test from "node:test";

import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import type { ExternalVisualVerifierCanaryResult } from "@/lib/external-visual-verifier-canary";
import {
  EXTERNAL_VISUAL_VERIFIER_HEALTH_RECEIPT_SCHEMA_VERSION,
  EXTERNAL_VISUAL_VERIFIER_HEALTH_TTL_SECONDS,
  readCurrentExternalVisualVerifierHealth,
  recordCurrentExternalVisualVerifierHealthSuccess,
  type ExternalVisualVerifierHealthClient,
} from "@/lib/external-visual-verifier-health";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

const RELEASE_COMMIT = "a".repeat(40);
const RECEIPT_ID = "10000000-0000-4000-8000-000000000001";
const CHECKED_AT = "2026-07-22T00:00:00.000Z";
const VALID_UNTIL = new Date(
  Date.parse(CHECKED_AT) + EXTERNAL_VISUAL_VERIFIER_HEALTH_TTL_SECONDS * 1_000,
).toISOString();
const UPDATE_CLIENT_SHA256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256 ?? "";
const PLATFORM_CONTRACT_VERSION =
  CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? 0;

const ENV = {
  VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT,
  OPENAI_API_KEY: "openai-test-key-one",
  BOTFLUENCERZ_IDENTITY_SECRET: "identity-test-secret-one",
  BOTFLUENCERZ_VISION_MODEL: "gpt-4o-mini",
  BOTFLUENCERZ_VISION_TIMEOUT_MS: "60000",
  BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY:
    "openai-fallback-test-key-one",
  BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL: "gpt-4.1-mini",
};

function healthyResult(): ExternalVisualVerifierCanaryResult {
  return {
    ok: true,
    check: "external_visual_verifiers",
    canary_version: "external-visual-verifiers-v1",
    status: "ok",
    model: "gpt-4o-mini",
    checked_at: CHECKED_AT,
    duration_ms: 400,
    lanes: [
      "first_identity",
      "established_show_self",
      "off_camera",
    ].map((name, index) => ({
      name: name as ExternalVisualVerifierCanaryResult["lanes"][number]["name"],
      status: "ok" as const,
      reason: null,
      latency_ms: 100 + index,
    })),
    provider_slots: ["primary", "fallback"].map((name, index) => ({
      name: name as ExternalVisualVerifierCanaryResult["provider_slots"][number]["name"],
      status: "ok" as const,
      reason: null,
      latency_ms: 50 + index,
      attempts: 1 as const,
    })),
  };
}

function expectedReceipt(args: Record<string, unknown>) {
  return {
    ok: true,
    schema_version: EXTERNAL_VISUAL_VERIFIER_HEALTH_RECEIPT_SCHEMA_VERSION,
    receipt_id: RECEIPT_ID,
    release_id: args.p_release_id,
    release_commit: args.p_release_commit,
    platform_contract_version: args.p_platform_contract_version,
    contract_sha256: args.p_contract_sha256,
    artifact_sha256: args.p_artifact_sha256,
    update_client_sha256: args.p_update_client_sha256,
    canary_version: args.p_canary_version,
    provider: args.p_provider,
    model: args.p_model,
    timeout_ms: args.p_timeout_ms,
    config_sha256: args.p_config_sha256,
    event_status: args.p_event_status ?? "healthy",
    checked_at: CHECKED_AT,
    valid_until: args.p_event_status === "critical" ? CHECKED_AT : VALID_UNTIL,
    unexpired: true,
  };
}

test("healthy exact canary records only release/config identity and bounded lane evidence", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client: ExternalVisualVerifierHealthClient = {
    async rpc(name, args) {
      calls.push({ name, args });
      return { data: expectedReceipt(args), error: null };
    },
  };
  const result = await recordCurrentExternalVisualVerifierHealthSuccess({
    client,
    result: healthyResult(),
    env: ENV,
  });

  assert.deepEqual(result, {
    status: "recorded",
    receipt_id: RECEIPT_ID,
    valid_until: VALID_UNTIL,
    reason: "external_visual_verifier_health_recorded",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.name, "record_external_visual_verifier_health_v1");
  assert.deepEqual(calls[0]?.args, {
    p_release_id: CURRENT_RUNTIME_RELEASE_ID,
    p_release_commit: RELEASE_COMMIT,
    p_platform_contract_version: PLATFORM_CONTRACT_VERSION,
    p_contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    p_artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    p_update_client_sha256: UPDATE_CLIENT_SHA256,
    p_canary_version: "external-visual-verifiers-v1",
    p_provider: "openai_chat_completions",
    p_model: "gpt-4o-mini",
    p_timeout_ms: 60000,
    p_config_sha256: calls[0]?.args.p_config_sha256,
    p_checked_at: CHECKED_AT,
    p_duration_ms: 400,
    p_event_status: "healthy",
    p_lane_evidence: healthyResult().lanes,
    p_provider_slot_evidence: healthyResult().provider_slots,
  });
  assert.match(String(calls[0]?.args.p_config_sha256), /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(calls[0]?.args).includes(ENV.OPENAI_API_KEY), false);
  assert.equal(
    JSON.stringify(calls[0]?.args).includes(
      ENV.BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY,
    ),
    false,
  );
  assert.equal(
    JSON.stringify(calls[0]?.args).includes(ENV.BOTFLUENCERZ_IDENTITY_SECRET),
    false,
  );
});

test("critical canaries append tombstones while malformed evidence never reaches RPC", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const client: ExternalVisualVerifierHealthClient = {
    async rpc(_name, args) {
      calls.push(args);
      return { data: expectedReceipt(args), error: null };
    },
  };
  const critical = healthyResult();
  critical.ok = false;
  critical.status = "critical";
  critical.provider_slots[1] = {
    ...critical.provider_slots[1],
    status: "critical",
    reason: "provider_slot_unavailable",
  };
  const partial = healthyResult();
  partial.lanes = partial.lanes.slice(0, 2);
  const wrongModel = healthyResult();
  wrongModel.model = "other-model";

  assert.deepEqual(
    await recordCurrentExternalVisualVerifierHealthSuccess({
      client,
      result: critical,
      env: ENV,
    }),
    {
      status: "recorded",
      receipt_id: RECEIPT_ID,
      valid_until: CHECKED_AT,
      reason: "external_visual_verifier_critical_recorded",
    },
  );
  assert.equal(calls[0]?.p_event_status, "critical");

  for (const result of [partial, wrongModel]) {
    assert.deepEqual(
      await recordCurrentExternalVisualVerifierHealthSuccess({
        client,
        result,
        env: ENV,
      }),
      {
        status: "not_recorded",
        receipt_id: null,
        valid_until: null,
        reason: "canary_result_not_healthy",
      },
    );
  }
  assert.equal(calls.length, 1);
});

test("missing exact release or credential identity fails closed before RPC", async () => {
  let calls = 0;
  const client: ExternalVisualVerifierHealthClient = {
    async rpc() {
      calls += 1;
      return { data: null, error: null };
    },
  };
  for (const env of [
    { ...ENV, VERCEL_GIT_COMMIT_SHA: undefined },
    { ...ENV, OPENAI_API_KEY: undefined },
    { ...ENV, BOTFLUENCERZ_IDENTITY_SECRET: undefined },
  ]) {
    assert.equal((await recordCurrentExternalVisualVerifierHealthSuccess({
      client,
      result: healthyResult(),
      env,
    })).status, "unavailable");
  }
  assert.equal(calls, 0);
});

test("strict health read accepts only an unexpired exact-release/config receipt", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client: ExternalVisualVerifierHealthClient = {
    async rpc(name, args) {
      calls.push({ name, args });
      return { data: expectedReceipt(args), error: null };
    },
  };
  const result = await readCurrentExternalVisualVerifierHealth({
    client,
    env: ENV,
  });

  assert.deepEqual(result, {
    status: "healthy",
    eligible: true,
    receipt_id: RECEIPT_ID,
    checked_at: CHECKED_AT,
    valid_until: VALID_UNTIL,
    reason: "current_exact_verifier_health_found",
  });
  assert.equal(
    calls[0]?.name,
    "read_current_external_visual_verifier_health_v1",
  );

  const malformed: ExternalVisualVerifierHealthClient = {
    async rpc(name, args) {
      assert.equal(name, "read_current_external_visual_verifier_health_v1");
      return {
        data: { ...expectedReceipt(args), unexpired: false },
        error: null,
      };
    },
  };
  assert.equal((await readCurrentExternalVisualVerifierHealth({
    client: malformed,
    env: ENV,
  })).status, "not_healthy");
});

test("ordered primary or fallback credential/model rotation changes the exact config query", async () => {
  const configHashes: string[] = [];
  const client: ExternalVisualVerifierHealthClient = {
    async rpc(_name, args) {
      configHashes.push(String(args.p_config_sha256));
      return {
        data: { ok: false, reason: "current_exact_verifier_health_not_found" },
        error: null,
      };
    },
  };
  await readCurrentExternalVisualVerifierHealth({ client, env: ENV });
  await readCurrentExternalVisualVerifierHealth({
    client,
    env: { ...ENV, OPENAI_API_KEY: "openai-test-key-two" },
  });
  await readCurrentExternalVisualVerifierHealth({
    client,
    env: { ...ENV, BOTFLUENCERZ_VISION_MODEL: "gpt-4.1-mini" },
  });
  await readCurrentExternalVisualVerifierHealth({
    client,
    env: {
      ...ENV,
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY:
        "openai-fallback-test-key-two",
    },
  });
  await readCurrentExternalVisualVerifierHealth({
    client,
    env: {
      ...ENV,
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_MODEL: "gpt-4o-mini",
    },
  });

  assert.equal(configHashes.length, 5);
  assert.equal(new Set(configHashes).size, 5);
});

test("duplicate fallback credentials fail health identity closed before RPC", async () => {
  let calls = 0;
  const client: ExternalVisualVerifierHealthClient = {
    async rpc() {
      calls += 1;
      return { data: null, error: null };
    },
  };
  const result = await readCurrentExternalVisualVerifierHealth({
    client,
    env: {
      ...ENV,
      BOTFLUENCERZ_VISUAL_VERIFIER_FALLBACK_OPENAI_API_KEY:
        ENV.OPENAI_API_KEY,
    },
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.eligible, false);
  assert.equal(calls, 0);
});

test("PostgreSQL timestamptz offset serialization is normalized without weakening binding", async () => {
  const client: ExternalVisualVerifierHealthClient = {
    async rpc(_name, args) {
      return {
        data: {
          ...expectedReceipt(args),
          checked_at: "2026-07-22T00:00:00+00:00",
          valid_until: "2026-07-22T01:30:00+00:00",
        },
        error: null,
      };
    },
  };

  assert.deepEqual(await recordCurrentExternalVisualVerifierHealthSuccess({
    client,
    result: healthyResult(),
    env: ENV,
  }), {
    status: "recorded",
    receipt_id: RECEIPT_ID,
    valid_until: VALID_UNTIL,
    reason: "external_visual_verifier_health_recorded",
  });
  assert.deepEqual(await readCurrentExternalVisualVerifierHealth({
    client,
    env: ENV,
  }), {
    status: "healthy",
    eligible: true,
    receipt_id: RECEIPT_ID,
    checked_at: CHECKED_AT,
    valid_until: VALID_UNTIL,
    reason: "current_exact_verifier_health_found",
  });
});
