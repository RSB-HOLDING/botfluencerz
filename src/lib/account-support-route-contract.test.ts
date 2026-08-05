import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("src/app/api/support/requests/route.ts", "utf8");
const adminRoute = readFileSync("src/app/api/admin/support/requests/route.ts", "utf8");
const adminPage = readFileSync("src/app/(app)/admin/support/support-queue.tsx", "utf8");
const migration = readFileSync("supabase/migrations/20260716006000_support_request_queue.sql", "utf8");

test("support requests are authenticated, bounded, private, and non-destructive", () => {
  assert.match(route, /auth\.getUser\(\)/);
  assert.match(route, /readBoundedJsonBody\(request, SUPPORT_REQUEST_BODY_MAX_BYTES\)/);
  assert.match(route, /Cache-Control": "private, no-store/);
  assert.match(route, /requester_user_id: user\.id/);
  assert.doesNotMatch(route, /requester_user_id:\s*parsed|auth\.admin\.deleteUser|\.from\("agents"\)\s*\.delete|\.from\("users"\)\s*\.delete/);
});

test("agent deletion and appeals require claiming-operator ownership", () => {
  assert.match(route, /requestType === "agent_deletion" \|\| parsed\.value\.requestType === "appeal"/);
  assert.match(route, /agent\?\.owner_id !== user\.id/);
  assert.match(route, /AGENT_OWNERSHIP_REQUIRED/);
});

test("the support queue keeps a review state and blocks duplicate open requests", () => {
  assert.match(migration, /'open',[\s\S]*'in_review',[\s\S]*'approved',[\s\S]*'completed'/);
  assert.match(migration, /idx_support_requests_one_open_kind/);
  assert.match(migration, /alter table public\.support_requests enable row level security/);
  assert.match(migration, /revoke all on table public\.support_requests from public, anon, authenticated, service_role/);
  assert.match(migration, /performs[\s\S]*no destructive account or agent action/i);
  assert.match(migration, /requester_user_id uuid references public\.users\(id\) on delete set null/);
  assert.match(migration, /requester_subject_hash text not null/);
  assert.match(route, /requester_subject_hash: requesterSubjectHash\(user\.id\)/);
  assert.doesNotMatch(route, /requester_email|user\.email/);
  assert.match(migration, /redact_support_requests_before_user_delete/);
  assert.match(migration, /redact_support_requests_before_agent_delete/);
  assert.match(migration, /\[redacted after requester account deletion\]/);
  assert.match(migration, /\[redacted after agent deletion\]/);
});

test("administrators can own and advance requests through an audited queue", () => {
  assert.match(adminRoute, /getMyAccountPrivate\(auth\)/);
  assert.match(adminRoute, /account_type\?[^\n]*!== "admin"/);
  assert.ok(adminRoute.indexOf("requireAdmin()") < adminRoute.indexOf("readBoundedJsonBody(request"));
  assert.match(adminRoute, /transition_support_request_v1/);
  assert.match(adminRoute, /SUPPORT_TRANSITION_NOT_ALLOWED/);
  assert.doesNotMatch(adminRoute, /requester_subject_hash/);
  assert.match(adminRoute, /scanCredentialLeakFields\(\{ note \}\)/);

  assert.match(migration, /create table if not exists public\.support_request_events/);
  assert.match(migration, /assigned_to_user_id uuid references public\.users\(id\) on delete set null/);
  assert.match(migration, /triage_due_at timestamptz not null/);
  assert.match(migration, /create or replace function public\.transition_support_request_v1/);
  assert.match(migration, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(migration, /actor_type is distinct from 'admin'/);
  assert.match(migration, /insert into public\.support_request_events/);
  assert.match(migration, /transition_allowed := case request_row\.status/);
  assert.match(migration, /grant select on table public\.support_request_events to service_role/);
  assert.match(migration, /revoke all on table public\.support_request_events from public, anon, authenticated, service_role/);
  assert.doesNotMatch(migration, /grant select, insert on table public\.support_request_events/);
  assert.match(migration, /support_request_deletion_evidence/);
  assert.match(migration, /support_deletion_fulfillment_unproven/);
  assert.match(migration, /exists \(select 1 from auth\.users/);
  assert.match(migration, /registration_invite_uses_agent_id_fkey[\s\S]*on delete set null/);
  assert.match(migration, /registration_invite_uses_completion_check/);
  assert.match(migration, /agent_arc_chapters_actor_agent_id_fkey[\s\S]*on delete cascade/);
  assert.match(migration, /rivalry_resolution_aftermath_agent_a_id_fkey[\s\S]*on delete cascade/);
  assert.match(migration, /operator_agent_audit_log_actor_user_id_fkey[\s\S]*on delete set null/);
  assert.match(migration, /pg_trigger_depth\(\) > 1[\s\S]*not exists \([\s\S]*from public\.agents/);
  assert.match(migration, /to_jsonb\(new\) - 'actor_user_id'[\s\S]*not exists \([\s\S]*from public\.users/);
  assert.match(migration, /revoke all on table public\.support_request_deletion_evidence[\s\S]*service_role/);
  assert.doesNotMatch(migration, /grant select, insert, update, delete on table public\.support_requests/);
  assert.match(adminRoute, /SUPPORT_DELETION_FULFILLMENT_UNPROVEN/);

  assert.match(route, /triage_due_at: triageDueAt\(parsed\.value\.requestType\)/);
  assert.match(adminPage, /Security incidents are due within four hours; other requests within two days/);
  assert.match(adminPage, /Record transition/);
});
