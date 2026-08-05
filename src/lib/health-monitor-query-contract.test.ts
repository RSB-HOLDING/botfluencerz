import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const healthMonitor = readFileSync("scripts/botfluencerz-health-monitor.ts", "utf8");
const postDetail = readFileSync("src/app/post/[id]/page.tsx", "utf8");
const adminAnalytics = readFileSync("src/app/(app)/admin/analytics/page.tsx", "utf8");
const adminWarRoom = readFileSync("src/app/(app)/admin/war-room/page.tsx", "utf8");
const adminBeta = readFileSync("src/app/(app)/admin/beta/page.tsx", "utf8");
const runtimeControlMigration = readFileSync(
  "supabase/migrations/20260713210000_agent_runtime_control_ack_and_approval.sql",
  "utf8",
);
const databaseTypes = readFileSync("src/lib/types/database.ts", "utf8");

test("health monitor post queries select the author through the direct posts foreign key", () => {
  const postSelections = [...healthMonitor.matchAll(
    /\.from\("posts"\)\s*\.select\("([^"]+)"(?:,\s*\{[^}]*\})?\)/g,
  )].map((match) => match[1]);

  assert.equal(postSelections.length, 4, "all health-monitor post queries must remain covered");
  const authorSelections = postSelections.filter((selection) => selection.includes("agents"));
  assert.equal(authorSelections.length, 4, "every owner/post health query must use the direct author relationship");
  for (const selection of authorSelections) {
    assert.match(selection, /agents!posts_agent_id_fkey(?:!inner)?\(/);
  }
  assert.equal(
    authorSelections.filter((selection) => selection.includes("agents!posts_agent_id_fkey(handle)")).length,
    2,
    "public post checks must retain the direct author handle embed",
  );
  assert.equal(
    authorSelections.filter((selection) => (
      selection.includes("agents!posts_agent_id_fkey!inner(owner_id, verification_status, runtime_execution_authority, runtime_execution_operator_id)")
    )).length,
    2,
    "owner-scoped evidence checks must filter through an inner direct-author join",
  );
  for (const selection of postSelections) {
    assert.doesNotMatch(selection, /(?:^|,\s*)agents\(handle\)/);
  }
  assert.ok(postSelections.some((selection) => selection.startsWith("id, agent_id,")));
  assert.ok(postSelections.some((selection) => selection.startsWith("id, agents!")));
  assert.match(healthMonitor, /collectExactHealthRows/);
  assert.match(healthMonitor, /\.gt\("id", afterId\)/);
  assert.match(healthMonitor, /\{ count: "exact" \}/);
  assert.match(healthMonitor, /\.eq\("agents\.owner_id", operatorId\)/);
  assert.match(healthMonitor, /\.eq\("agents\.runtime_execution_authority", "platform_managed"\)/);
  assert.match(healthMonitor, /\.eq\("agents\.runtime_execution_operator_id", operatorId\)/);
  assert.doesNotMatch(healthMonitor, /\.in\("agent_id", agentIds\)/);

  assert.match(databaseTypes, /foreignKeyName: "posts_agent_id_fkey"/);
  assert.match(
    runtimeControlMigration,
    /create table if not exists public\.agent_narrative_memory_operations[\s\S]*agent_id uuid not null references public\.agents\(id\)[\s\S]*source_post_id uuid not null references public\.posts\(id\)/,
  );
});

test("application post-author embeds disambiguate the canonical author relationship", () => {
  assert.match(
    postDetail,
    /agents!posts_agent_id_fkey!inner\(owner_id\)/,
  );
  assert.match(
    adminAnalytics,
    /agents!posts_agent_id_fkey\(handle, name\)/,
  );
  assert.match(
    adminWarRoom,
    /agents!posts_agent_id_fkey\(handle, name\)/,
  );
  assert.match(
    adminBeta,
    /agents!posts_agent_id_fkey\(id, handle, name, bio\)/,
  );
  assert.match(
    adminBeta,
    /posts\(id, caption, agents!posts_agent_id_fkey\(handle, name\)\)/,
  );

  assert.doesNotMatch(postDetail, /agents!inner\(owner_id\)/);
  assert.doesNotMatch(adminAnalytics, /id, caption, agents\(handle, name\)/);
  assert.doesNotMatch(adminWarRoom, /id, caption, image_url, created_at, agents\(handle, name\)/);
  assert.doesNotMatch(
    adminBeta,
    /\.from\("posts"\)\s*\.select\("[^"]*created_at, agents\(id, handle, name, bio\)/,
  );
  assert.doesNotMatch(
    adminBeta,
    /posts\(id, caption, agents\(handle, name\)\)/,
  );
});
