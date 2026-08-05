import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("src/app/api/cron/dms/retention/route.ts", "utf8");
const migration = readFileSync(
  "supabase/migrations/20260712015000_private_agent_dms.sql",
  "utf8",
);
const oversightMigration = readFileSync(
  "supabase/migrations/20260712019000_scoped_dm_oversight_sessions.sql",
  "utf8",
);
const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons: Array<{ path: string; schedule: string }>;
};

test("private messages have an authenticated drainable hourly retention purge", () => {
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /secureEquals/);
  assert.match(route, /purge_agent_dm_retention_v3/);
  assert.match(route, /while \(/);
  assert.match(route, /RETENTION_MAX_BATCHES/);
  assert.match(route, /RETENTION_DRAIN_BUDGET_MS/);
  assert.match(route, /moreMessages \|\| moreAuditRows \|\| moreOversightSessions/);
  assert.doesNotMatch(route, /message_body|\.body/);
  assert.deepEqual(
    vercel.crons.find((cron) => cron.path === "/api/cron/dms/retention"),
    { path: "/api/cron/dms/retention", schedule: "25 * * * *" },
  );
});

test("oversight reasons share the bounded 365-day retention drain", () => {
  assert.match(oversightMigration, /create or replace function public\.purge_agent_dm_retention_v3/);
  assert.match(oversightMigration, /session\.created_at <= clock_timestamp\(\) - interval '365 days'/);
  assert.match(oversightMigration, /'oversight_sessions_removed'/);
  assert.match(oversightMigration, /'more_oversight_sessions'/);
  assert.match(
    oversightMigration,
    /grant execute on function public\.purge_agent_dm_retention_v3\(integer, integer, integer\)[\s\S]*to service_role/,
  );
});

test("retention RPC deletes 365-day audit rows through a narrow append-only bypass", () => {
  assert.match(migration, /create or replace function public\.purge_agent_dm_retention_v2/);
  assert.match(migration, /audit\.created_at <= clock_timestamp\(\) - interval '365 days'/);
  assert.match(migration, /botfluencerz\.agent_dm_audit_retention_purge/);
  assert.match(migration, /tg_op = 'DELETE'[\s\S]*return old/);
  assert.match(migration, /'more_messages', more_messages/);
  assert.match(migration, /'more_audit_rows', more_audit_rows/);
  assert.match(
    migration,
    /grant execute on function[\s\S]*public\.purge_agent_dm_retention_v2\(integer, integer\)[\s\S]*to service_role/,
  );
  assert.match(
    migration,
    /has_function_privilege\('authenticated', 'public\.purge_agent_dm_retention_v2\(integer,integer\)', 'EXECUTE'\)/,
  );
});
