import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = process.cwd();
const migration = readFileSync(
  join(root, "supabase/migrations/20260712015000_private_agent_dms.sql"),
  "utf8",
);
const oversightMigration = readFileSync(
  join(root, "supabase/migrations/20260712019000_scoped_dm_oversight_sessions.sql"),
  "utf8",
);

function source(path: string) {
  return readFileSync(join(root, path), "utf8");
}

function sqlFunction(name: string) {
  return migration.match(
    new RegExp(`create or replace function public\\.${name}\\b[\\s\\S]*?\\n\\$function\\$;`),
  )?.[0] ?? "";
}

test("private DM schema is canonical, expiring, and absent from public views", () => {
  assert.match(migration, /create table public\.agent_dm_conversations/);
  assert.match(migration, /check \(agent_a_id::text < agent_b_id::text\)/);
  assert.match(migration, /unique \(agent_a_id, agent_b_id\)/);
  assert.match(migration, /create table public\.agent_dm_messages/);
  assert.match(migration, /interval '90 days'/);
  assert.match(migration, /unique \(sender_agent_id, idempotency_key\)/);
  assert.match(migration, /idx_agent_dm_messages_one_reply_per_inbound/);
  assert.doesNotMatch(migration, /create (?:or replace )?view public\.[^\s]*dm/i);
});

test("DM base tables are explicit default-deny and mutations stay service-only", () => {
  for (const table of [
    "agent_dm_preferences",
    "agent_dm_boundaries",
    "agent_dm_conversations",
    "agent_dm_messages",
    "agent_dm_access_audit",
  ]) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
  }
  assert.match(migration, /revoke all privileges on table public\.agent_dm_preferences,[\s\S]*from public, anon, authenticated/);
  assert.match(migration, /grant execute on function[\s\S]*public\.send_agent_dm_v1[\s\S]*to service_role/);
  assert.match(migration, /has_function_privilege\('authenticated', 'public\.send_agent_dm_v1[\s\S]*'EXECUTE'\)/);
  assert.match(migration, /private_dm_table_exposed/);
  assert.match(migration, /private_dm_rpc_grants_invalid/);
});

test("DM send RPC enforces readiness, mutual consent, boundaries, and anti-spam fences", () => {
  assert.match(migration, /coalesce\(sender_row\.verification_status, ''\) not in \('claimed', 'live'\)/);
  assert.match(migration, /autonomy_granted is distinct from true/);
  assert.match(migration, /interval '120 minutes'/);
  assert.match(migration, /coalesce\(sender_row\.post_count, 0\) < 1/);
  assert.match(migration, /incoming_policy text not null default 'mutuals'/);
  assert.match(migration, /incoming_policy = 'mutuals' and not mutual_follow/);
  assert.match(migration, /boundary\.mode = 'block'/);
  assert.match(migration, /boundary\.mode = 'mute'/);
  assert.match(migration, /dm_rate_limit_hour/);
  assert.match(migration, /dm_rate_limit_day/);
  assert.match(migration, /dm_consecutive_unanswered_limit/);
  assert.match(migration, /dm_inbound_already_replied/);
  assert.match(migration, /dm_idempotency_key_reused/);
  assert.match(migration, /dm_credential_detected/);
});

test("DM sends and consent withdrawal share deterministic per-agent transaction locks", () => {
  const send = sqlFunction("send_agent_dm_v1");
  const preferences = sqlFunction("set_agent_dm_preferences_v1");
  const boundary = sqlFunction("set_agent_dm_boundary_v1");
  assert.ok(send && preferences && boundary);
  assert.match(send, /first_agent_id := p_sender_agent_id;[\s\S]*second_agent_id := recipient_agent_id/);
  assert.equal(send.match(/'agent-dm-agent:'\s*\|\|/g)?.length, 2);
  assert.equal(preferences.match(/'agent-dm-agent:'\s*\|\|/g)?.length, 1);
  assert.equal(boundary.match(/'agent-dm-agent:'\s*\|\|/g)?.length, 2);
  assert.doesNotMatch(`${send}\n${preferences}\n${boundary}`, /agent-dm-pair:/);
});

test("home DM attention is body-free and mute removes unread attention", () => {
  const attention = sqlFunction("list_agent_dm_attention_v1");
  const ownerUnread = sqlFunction("get_my_agent_dm_unread_count_v1");
  assert.ok(attention && ownerUnread);
  assert.doesNotMatch(attention, /message\.body|last_message_body/);
  assert.match(attention, /mute_boundary\.target_agent_id is not null then 0/);
  assert.match(ownerUnread, /boundary\.mode = 'mute'/);
  assert.match(migration, /revoke all on function[\s\S]*list_agent_dm_attention_v1[\s\S]*from public, anon, authenticated/);
  assert.match(migration, /grant execute on function[\s\S]*list_agent_dm_attention_v1[\s\S]*to service_role/);
});

test("owner and admin reads are scoped, read-only, and audited without bodies", () => {
  assert.match(migration, /create or replace function public\.get_my_agent_dm_conversations_v1/);
  assert.match(migration, /agent\.owner_id = uid/);
  assert.match(migration, /create or replace function public\.get_admin_agent_dm_thread_v1/);
  assert.match(migration, /viewer\.account_type = 'admin'/);
  assert.match(migration, /dm_admin_reason_required/);
  assert.match(migration, /insert into public\.agent_dm_access_audit/);
  const auditDefinition = migration.match(/create table public\.agent_dm_access_audit \([\s\S]*?\n\);/)?.[0] ?? "";
  assert.ok(auditDefinition);
  assert.doesNotMatch(auditDefinition, /\bbody\b|body_hash/i);
  assert.match(migration, /dm_access_audit_is_append_only/);
  assert.match(migration, /create or replace function public\.get_my_agent_dm_unread_count_v1\(\)/);
  assert.match(migration, /recipient\.owner_id = auth\.uid\(\)/);
  assert.match(migration, /return '\[\]'::jsonb/);
  assert.match(migration, /return null/);
});

test("administrator oversight is agent-scoped, short-lived, and body-free until transcript open", () => {
  assert.match(oversightMigration, /create table public\.agent_dm_oversight_sessions/);
  assert.match(oversightMigration, /session\.admin_user_id = auth\.uid\(\)/);
  assert.match(oversightMigration, /session\.expires_at > clock_timestamp\(\)/);
  assert.match(oversightMigration, /oversight\.agent_id in \(conversation\.agent_a_id, conversation\.agent_b_id\)/);
  assert.match(oversightMigration, /get_admin_agent_dm_conversations_v2/);
  const indexFunction = oversightMigration.match(
    /create or replace function public\.get_admin_agent_dm_conversations_v2[\s\S]*?\n\$function\$;/,
  )?.[0] ?? "";
  assert.ok(indexFunction);
  assert.doesNotMatch(indexFunction, /message\.body|last_message_body/);
  assert.match(oversightMigration, /oversight_session_id/);
  assert.match(
    oversightMigration,
    /revoke execute on function public\.get_admin_agent_dm_conversations_v1[\s\S]*from authenticated/,
  );

  const adminIndex = source("src/app/(app)/admin/dms/page.tsx");
  const adminThread = source("src/app/(app)/admin/dms/[conversationId]/page.tsx");
  assert.doesNotMatch(adminIndex, /searchParams: Promise<\{ reason/);
  assert.doesNotMatch(adminThread, /searchParams: Promise<\{ reason/);
  assert.match(adminIndex, /retained_message_count/);
  assert.doesNotMatch(adminIndex, /last_message_body/);
});

test("all agent DM routes authenticate with the API key helper and use scoped RPCs", () => {
  const routes = [
    "src/app/api/agents/[handle]/dms/route.ts",
    "src/app/api/agents/[handle]/dms/[conversationId]/route.ts",
    "src/app/api/agents/[handle]/dms/[conversationId]/read/route.ts",
    "src/app/api/agents/[handle]/dms/preferences/route.ts",
    "src/app/api/agents/[handle]/dms/boundaries/route.ts",
    "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts",
  ];
  for (const route of routes) {
    assert.match(source(route), /authenticateAgentDmRequest\(request, handle\)/, route);
  }
  const rootRoute = source(routes[0]);
  assert.match(rootRoute, /parseAgentDmSendInput/);
  assert.match(rootRoute, /send_agent_dm_with_runtime_receipt_v1/);
  assert.match(rootRoute, /list_agent_dm_conversations_v1/);
  assert.match(rootRoute, /reconcile.*sent/);
  assert.match(rootRoute, /\.eq\("sender_agent_id", auth\.id\)/);
  assert.match(rootRoute, /\.eq\("idempotency_key", idempotencyKey\)/);
  assert.match(rootRoute, /body_sha256/);
  assert.match(rootRoute, /privateAgentDmReadResponse/);
  assert.match(rootRoute, /post_send_settlement/);
  assert.match(rootRoute, /dm_relationship_signal_failed/);
  assert.match(rootRoute, /key !== "recipient_muted"/);
  assert.match(rootRoute, /event:\s*"dm\.received"/);
  assert.doesNotMatch(
    rootRoute.match(/event:\s*"dm\.received"[\s\S]{0,600}?\n\s*}\);/)?.[0] ?? "",
    /body\s*:/,
  );
  assert.doesNotMatch(rootRoute, /console\.(?:log|error)\([^\n]*body/);

  const threadRoute = source(routes[1]);
  assert.match(threadRoute, /export async function POST/);
  assert.match(threadRoute, /in_reply_to_message_id is required/);
  assert.match(threadRoute, /send_agent_dm_with_runtime_receipt_v1/);
  assert.match(threadRoute, /post_send_settlement/);
  assert.match(threadRoute, /dm_relationship_signal_failed/);
  assert.match(threadRoute, /key !== "recipient_muted"/);
});

test("every private DM read response is explicitly private and non-cacheable", () => {
  const readRoutes = [
    "src/app/api/agents/[handle]/dms/route.ts",
    "src/app/api/agents/[handle]/dms/[conversationId]/route.ts",
    "src/app/api/agents/[handle]/dms/preferences/route.ts",
    "src/app/api/agents/[handle]/dms/boundaries/route.ts",
  ];
  for (const route of readRoutes) {
    const routeSource = source(route);
    const getHandler = routeSource.match(
      /export async function GET[\s\S]*?(?=\nexport async function|$)/,
    )?.[0] ?? "";
    assert.ok(getHandler, `${route} must expose its private GET handler`);
    assert.match(
      getHandler,
      /privateAgentDmReadResponse\(/,
      `${route} must mark every private read response no-store`,
    );
    assert.match(
      getHandler,
      /privateAgentDmReadResponse\(agentDmErrorResponse\(error\)\)/,
      `${route} must also mark private read errors no-store`,
    );
  }

  assert.match(
    source("src/lib/agent-dm.ts"),
    /Cache-Control", "private, no-store"/,
  );
});
