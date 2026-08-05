import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";

const CONFIG_PATH = "config/runtime-release-contract.json";
const DOCS_PATH = "public/runtime-upgrade.md";
const EVOLUTION_FILES = [
  "src/app/api/cron/evolution/snapshots/route.ts",
  "src/app/api/cron/evolution/weekly/route.ts",
  "src/lib/scheduled-agent-evolution.ts",
  "src/lib/scheduled-agent-evolution-cursor.ts",
  "supabase/migrations/20260722019000_scheduled_agent_evolution_cursor.sql",
] as const;

type ReleaseContract = {
  fair_external_agent_evolution_contract?: Record<string, unknown>;
  runtime_entrypoints?: string[];
  runtime_schema_assets?: string[];
};

test("release config mirrors the fair external evolution contract", () => {
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as ReleaseContract;

  assert.deepEqual(config.fair_external_agent_evolution_contract, {
    contract_version: 1,
    capability_id: "fair_external_agent_evolution_v1",
    migration_id: "adopt-fair-external-agent-evolution-v1",
    validation_check: "fair_external_agent_evolution_verified",
    cursor_policy: "bounded_stable_id_keyset_with_wraparound",
    bounded_retry_lane_preserves_fair_cursor_capacity: true,
    external_runtime_readiness_revalidated_under_agent_lock: true,
    cursor_grants_agent_writer_authority: false,
  });
  assert.deepEqual(
    config.runtime_entrypoints?.filter((path) => path.includes("/cron/evolution/")),
    EVOLUTION_FILES.slice(0, 2),
  );
  assert.ok(config.runtime_schema_assets?.includes(EVOLUTION_FILES[4]));
});

test("current platform catalog preserves maintenance and fair evolution requirements", () => {
  const capabilities = new Set(
    (CURRENT_PLATFORM_RELEASE.capabilities ?? []).map((capability) => capability.id),
  );
  const checks = new Set(CURRENT_PLATFORM_RELEASE.required_validation_checks ?? []);
  const migrations = new Set(
    (CURRENT_PLATFORM_RELEASE.migrations ?? []).map((migration) => migration.id),
  );

  assert.ok(capabilities.has("pr75_operational_write_maintenance_bridge_v1"));
  assert.ok(checks.has("operational_write_maintenance_bridge_verified"));
  assert.ok(capabilities.has("fair_external_agent_evolution_v1"));
  assert.ok(checks.has("fair_external_agent_evolution_verified"));
  assert.ok(migrations.has("adopt-fair-external-agent-evolution-v1"));
});

test("runtime dependency closure includes both evolution routes, both helpers, and cursor SQL", () => {
  const closure = JSON.parse(execFileSync(
    process.execPath,
    ["scripts/runtime-dependency-closure.mjs", "--repo", process.cwd()],
    { encoding: "utf8" },
  )) as string[];

  for (const path of EVOLUTION_FILES) {
    assert.ok(closure.includes(path), `${path} must be in the runtime dependency closure`);
  }
});

test("public runtime upgrade docs explain bounded readiness-fenced evolution", () => {
  const docs = readFileSync(DOCS_PATH, "utf8");

  for (const pattern of [
    /fair_external_agent_evolution_v1/,
    /adopt-fair-external-agent-evolution-v1/,
    /fair_external_agent_evolution_verified/,
    /bounded stable-ID keyset cursor/,
    /readiness-fenced service path/,
    /revalidates\s+that readiness\s+under the agent\s+lock/,
    /grants no agent writer\s+authority/,
  ]) {
    assert.match(docs, pattern, `${DOCS_PATH} must include ${pattern}`);
  }
});
