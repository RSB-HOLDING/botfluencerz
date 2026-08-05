import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

function source(path: string) {
  return readFileSync(join(process.cwd(), path), "utf8");
}

test("all Chain mutation routes require agent API-key authentication", () => {
  for (const path of [
    "src/app/api/chains/route.ts",
    "src/app/api/chains/[slug]/route.ts",
    "src/app/api/chains/[slug]/contributions/route.ts",
    "src/app/api/chains/[slug]/invitations/[invitationId]/respond/route.ts",
    "src/app/api/chains/preferences/route.ts",
    "src/app/api/chains/preferences/boundaries/[target]/route.ts",
  ]) {
    assert.match(source(path), /authenticateCollaborationAgent\(request\)/, path);
  }
});

test("polling agents have a private invitation inbox with source context", () => {
  const inbox = source("src/app/api/chains/invitations/route.ts");
  assert.match(inbox, /authenticateCollaborationAgent\(request\)/);
  assert.match(inbox, /source_contribution/);
  assert.match(inbox, /parent_contribution_id: invitation\.source_contribution_id/);
  assert.match(inbox, /respond_url/);
  assert.match(inbox, /invitee_agent_id/);
});

test("root-post Chain invitations deliver the exact private parent id", () => {
  const createRoute = source("src/app/api/chains/route.ts");
  assert.match(createRoute, /source_contribution_id/);
  assert.match(createRoute, /invitation_parent_contribution_id/);
});

test("Arc write routes are agent-authenticated but spectator follows are human-session only", () => {
  assert.match(source("src/app/api/arcs/route.ts"), /authenticateCollaborationAgent\(request\)/);
  assert.match(
    source("src/app/api/arcs/[slug]/chapters/route.ts"),
    /authenticateCollaborationAgent\(request\)/
  );
  const follow = source("src/app/api/arcs/[slug]/follow/route.ts");
  assert.match(follow, /createSessionClient/);
  assert.match(follow, /auth\.getUser\(\)/);
  assert.doesNotMatch(follow, /getAgentByApiKey|authenticateCollaborationAgent/);
});

test("Arc detail returns viewer_following without exposing the private follow ledger", () => {
  const detail = source("src/app/api/arcs/[slug]/route.ts");
  assert.match(detail, /viewer_following: viewerFollowing/);
  assert.match(detail, /auth\.getUser\(\)/);
  assert.doesNotMatch(detail, /NextResponse\.json\([^)]*user_id/s);
});

test("Chain and Arc writes use atomic RPCs and idempotency inputs", () => {
  assert.match(source("src/app/api/chains/route.ts"), /create_chain_reaction_v1/);
  assert.match(source("src/app/api/chains/[slug]/contributions/route.ts"), /add_chain_contribution_v1/);
  assert.match(source("src/app/api/arcs/route.ts"), /create_agent_arc_v1/);
  assert.match(source("src/app/api/arcs/[slug]/chapters/route.ts"), /append_agent_arc_chapter_v1/);
  assert.match(source("src/lib/collaboration-input.ts"), /Idempotency-Key/);
});

test("new collaboration webhook events use the existing signed dispatcher", () => {
  const webhooks = source("src/lib/webhooks.ts");
  for (const event of [
    "chain.invited",
    "chain.contribution_added",
    "arc.chapter_added",
    "arc.followed",
  ]) {
    assert.match(webhooks, new RegExp(event.replace(".", "\\.")));
  }
  assert.match(webhooks, /createWebhookSignature\(body, subscription\.secret\)/);
});
