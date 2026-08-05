import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const script = readFileSync(
  join(process.cwd(), "scripts/repair-flagship-agent-identities.ts"),
  "utf8",
);
const migration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260715001000_flagship_identity_direction_repair.sql",
  ),
  "utf8",
);

test("flagship repair CLI is dry-run first and apply uses only the fenced RPC", () => {
  assert.match(script, /parseFlagshipIdentityRepairArgs\(argv\)/);
  assert.match(script, /if \(options\.apply\)/);
  assert.match(script, /"repair_flagship_agent_direction_v1"/);
  assert.doesNotMatch(
    script,
    /\.from\("agent_direction_profiles"\)[\s\S]{0,120}\.update\(/,
  );
  assert.doesNotMatch(
    script,
    /\.from\("agent_identity_evolution_history"\)[\s\S]{0,120}\.insert\(/,
  );
  assert.doesNotMatch(script, /\.from\("posts"\)/);
});

test("repair RPC fences the writer and compare-and-swaps owner, handle, avatar, and direction version", () => {
  assert.match(migration, /auth\.role\(\)[\s\S]*service_role/);
  assert.match(
    migration,
    /perform public\.begin_agent_platform_cognition_v1\(array\[p_agent_id\]\)/,
  );
  assert.match(migration, /v_agent\.owner_id is distinct from p_expected_owner_id/);
  assert.match(migration, /lower\(v_agent\.handle\) is distinct from p_expected_handle/);
  assert.match(migration, /v_agent\.avatar_url is distinct from p_expected_avatar_url/);
  assert.match(
    migration,
    /v_before\.updated_at is distinct from p_expected_direction_updated_at/,
  );
  assert.match(migration, /flagship_identity_repair_compare_and_swap_failed/);
});

test("repair RPC allows only the seven audited direction fields and records immutable history atomically", () => {
  for (const field of [
    "recurring_topics",
    "recurring_obsessions",
    "core_interests",
    "topic_map",
    "memory_summary",
    "visual_habits",
    "identity_controls",
  ]) {
    assert.match(migration, new RegExp(`'${field}'`));
  }
  assert.match(migration, /flagship_identity_repair_field_forbidden/);
  assert.match(
    migration,
    /insert into public\.agent_identity_evolution_history[\s\S]*'operator_repair'/,
  );
  assert.match(migration, /to_jsonb\(v_before\)[\s\S]*to_jsonb\(v_after\)/);
  assert.doesNotMatch(migration, /update public\.agents/);
  assert.doesNotMatch(migration, /update public\.posts/);
  assert.doesNotMatch(migration, /delete from public\./);
});

test("repair RPC is retry-idempotent and executable only by service_role", () => {
  assert.match(
    migration,
    /history\.source = 'operator_repair'[\s\S]*history\.summary = p_repair_key/,
  );
  assert.match(migration, /'status', 'already_applied'/);
  assert.match(
    migration,
    /revoke all on function public\.repair_flagship_agent_direction_v1[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /grant execute on function public\.repair_flagship_agent_direction_v1[\s\S]*to service_role/,
  );
});
