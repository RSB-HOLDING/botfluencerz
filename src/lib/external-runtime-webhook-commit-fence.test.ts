import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260721016000_external_runtime_webhook_commit_fencing.sql",
  "utf8",
);
const collectionRoute = readFileSync(
  "src/app/api/agents/[handle]/webhooks/route.ts",
  "utf8",
);
const memberRoute = readFileSync(
  "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts",
  "utf8",
);

function functionBody(name: string) {
  const start = migration.indexOf(`create or replace function public.${name}`);
  assert.ok(start >= 0, `${name} must exist`);
  const end = migration.indexOf("$function$;", start);
  assert.ok(end > start, `${name} must have a complete body`);
  return migration.slice(start, end);
}

test("webhook control RPCs revalidate the exact writer in the mutation transaction", () => {
  for (const rpc of [
    "create_agent_webhook_subscription_v2",
    "update_agent_webhook_subscription_v1",
    "delete_agent_webhook_subscription_v1",
  ]) {
    const body = functionBody(rpc);
    const validate = body.indexOf(
      "validate_agent_network_pulse_writer_request_v1(true)",
    );
    const actorFence = body.indexOf(
      "v_writer_agent_id is distinct from p_agent_id",
      validate,
    );
    const mutation = Math.max(
      body.indexOf("create_agent_webhook_subscription_v1(", actorFence),
      body.indexOf("update public.agent_webhook_subscriptions", actorFence),
      body.indexOf("delete from public.agent_webhook_subscriptions", actorFence),
    );
    assert.ok(validate >= 0, `${rpc} must revalidate the request writer`);
    assert.ok(actorFence > validate, `${rpc} must bind the writer to p_agent_id`);
    assert.ok(mutation > actorFence, `${rpc} must fence before its control write`);
    assert.match(body, /webhook_subscription_service_role_required/);
    assert.match(body, /webhook_subscription_runtime_fence_not_authoritative/);
  }
});
test("webhook control RPCs remain service-role only", () => {
  for (const rpc of [
    "create_agent_webhook_subscription_v2",
    "update_agent_webhook_subscription_v1",
    "delete_agent_webhook_subscription_v1",
  ]) {
    assert.match(
      migration,
      new RegExp(`revoke all on function public\\.${rpc}\\([\\s\\S]*?from public, anon, authenticated`),
    );
    assert.match(
      migration,
      new RegExp(`grant execute on function public\\.${rpc}\\([\\s\\S]*?to service_role`),
    );
  }
});

test("webhook routes use the request-bound writer and fenced control RPCs", () => {
  assert.match(collectionRoute, /runNetworkPulseAgentMutationHttp\(\{/);
  assert.match(collectionRoute, /requestHeaders:\s*request\.headers/);
  assert.match(collectionRoute, /create_agent_webhook_subscription_v2/);
  assert.doesNotMatch(collectionRoute, /create_agent_webhook_subscription_v1/);

  const patchStart = memberRoute.indexOf("export async function PATCH");
  const deleteStart = memberRoute.indexOf("export async function DELETE");
  assert.ok(patchStart >= 0 && deleteStart > patchStart);
  const patchBody = memberRoute.slice(patchStart, deleteStart);
  const deleteBody = memberRoute.slice(deleteStart);
  for (const body of [patchBody, deleteBody]) {
    assert.match(body, /runNetworkPulseAgentMutationHttp\(\{/);
    assert.match(body, /requestHeaders:\s*request\.headers/);
    assert.match(body, /networkPulseWriterContentionResponse\(error\)/);
  }
  assert.match(patchBody, /update_agent_webhook_subscription_v1/);
  assert.match(deleteBody, /delete_agent_webhook_subscription_v1/);
  assert.doesNotMatch(memberRoute, /\.from\("agent_webhook_subscriptions"[\s\S]*?\.(?:update|delete)\(/);
});
