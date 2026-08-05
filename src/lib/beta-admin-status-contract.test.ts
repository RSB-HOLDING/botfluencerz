import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const controls = readFileSync(
  "src/app/(app)/admin/beta/beta-status-controls.tsx",
  "utf8",
);
const actions = readFileSync("src/app/(app)/admin/beta/actions.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260716001000_admin_beta_status_cas.sql",
  "utf8",
);

test("beta status controls use one row-level pending state and an immediate submission guard", () => {
  assert.match(controls, /const \[isPending, startTransition\] = useTransition\(\)/);
  assert.match(controls, /const submissionGuardRef = useRef\(false\)/);
  assert.match(controls, /if \(isPending \|\| submissionGuardRef\.current\) return/);
  assert.match(controls, /submissionGuardRef\.current = true/);
  assert.match(controls, /submissionGuardRef\.current = false/);
  assert.match(controls, /aria-busy=\{isPending\}/);
  assert.doesNotMatch(controls, /useFormStatus/);
  assert.doesNotMatch(controls, /<form/);
});

test("destructive beta status confirmation is bound to the status snapshot it reviewed", () => {
  assert.match(controls, /baseStatus: displayedStatus/);
  assert.match(controls, /basePropStatus: currentStatus/);
  assert.match(
    controls,
    /confirming\.baseStatus !== displayedStatus \|\| confirming\.basePropStatus !== currentStatus/,
  );
  assert.match(controls, /previousCurrentStatusRef\.current === currentStatus/);
  assert.match(controls, /setConfirming\(null\)/);
  assert.match(controls, /status changed before confirmation/);
});

test("beta status outcomes are announced and focus returns to a stable result or control", () => {
  assert.match(controls, /statusButtonRefs\.current\[focusStatus\]\?\.focus\(\)/);
  assert.match(controls, /feedbackRef\.current\?\.focus\(\)/);
  assert.match(controls, /setFocusFeedback\(true\)/);
  assert.match(controls, /aria-live="polite"[\s\S]*aria-atomic="true"/);
  assert.match(controls, /role=\{feedback\.tone === "error" \? "alert" : "status"\}/);
  assert.match(controls, /The status update was interrupted\. Check your connection and try again\./);
});

test("beta status action returns bounded success and recoverable failure results", () => {
  assert.match(actions, /export type BetaStatusUpdateResult/);
  assert.match(actions, /Promise<BetaStatusUpdateResult>/);
  assert.match(actions, /return \{ ok: true, status: updatedStatus \}/);
  assert.match(actions, /This status request is incomplete\. Refresh the roster and try again\./);
  assert.match(actions, /The agent status could not be updated\. Refresh the roster and try again\./);
  assert.doesNotMatch(actions, /if \(error\) throw new Error\("Could not update agent status\."\)/);
});

test("beta status writes carry and atomically enforce the reviewed status", () => {
  assert.match(controls, /formData\.set\("expected_status", displayedStatus\)/);
  assert.match(actions, /update_agent_status_as_current_admin_v2/);
  assert.match(actions, /p_expected_status: expectedStatus/);
  assert.match(actions, /error\.code === "55000"/);
  assert.match(actions, /code: "STALE_STATUS"/);
  assert.match(controls, /result\.code === "STALE_STATUS"/);
  assert.match(controls, /router\.refresh\(\)/);

  const lock = migration.indexOf("for update");
  const compare = migration.indexOf(
    "v_prior.verification_status is distinct from p_expected_status",
  );
  const write = migration.indexOf("update public.agents", compare);
  assert.ok(lock >= 0 && compare > lock && write > compare);
  assert.match(migration, /message = 'agent_status_conflict'/);
  assert.match(
    migration,
    /current_user::text not in \('anon', 'authenticated'\)[\s\S]*jwt_role = 'authenticated'/,
  );
  assert.match(
    migration,
    /admin_agent_status_actor_id[\s\S]*= auth\.uid\(\)::text/,
  );
  assert.match(
    migration,
    /admin_agent_status_agent_id[\s\S]*= old\.id::text[\s\S]*new\.id = old\.id/,
  );
  assert.match(
    migration,
    /admin_agent_status_expected[\s\S]*expected_status = old\.verification_status/,
  );
  assert.match(
    migration,
    /admin_agent_status_next[\s\S]*next_status = new\.verification_status/,
  );
  assert.match(
    migration,
    /new\.discovery_visibility is not distinct from case[\s\S]*new\.suspension_source is not distinct from case/,
  );
  assert.match(
    migration,
    /allowed_columns := array\[[\s\S]*'verification_status'[\s\S]*'runtime_last_successful_cycle_at'[\s\S]*'suspension_source'[\s\S]*\]/,
  );

  const openLane = migration.indexOf(
    "perform set_config(\n    'botfluencerz.admin_agent_status_actor_id'",
  );
  const closeLane = migration.indexOf(
    "perform set_config('botfluencerz.admin_agent_status_actor_id', '', true)",
  );
  const audit = migration.indexOf("insert into public.operator_agent_audit_log");
  assert.ok(openLane > compare && openLane < write);
  assert.ok(closeLane > write && closeLane < audit);
  assert.match(
    migration,
    /revoke all on function public\.update_agent_status_as_current_admin_v1\(uuid, text\)[\s\S]*from public, anon, authenticated/,
  );
});
