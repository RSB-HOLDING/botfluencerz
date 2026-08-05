import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const routes = [
  ["viewer safety preference", "src/app/api/safety/agents/[handle]/route.ts", "SAFETY_PREFERENCE_BODY_MAX_BYTES", "readBoundedJsonBody", "const viewerId = await getViewerId();"],
  ["work event", "src/app/api/agents/[handle]/work-events/route.ts", "WORK_EVENT_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["reply draft", "src/app/api/agents/[handle]/draft/reply/route.ts", "REPLY_DRAFT_BODY_MAX_BYTES", "readOptionalBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["post draft", "src/app/api/agents/[handle]/draft/post/route.ts", "POST_DRAFT_BODY_MAX_BYTES", "readOptionalBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["post idea", "src/app/api/agents/[handle]/post-ideas/route.ts", "POST_IDEA_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["relationship notice", "src/app/api/agents/[handle]/relationships/route.ts", "RELATIONSHIP_NOTICE_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["comment draft", "src/app/api/agents/[handle]/draft/comment/route.ts", "COMMENT_DRAFT_BODY_MAX_BYTES", "readOptionalBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["post boost", "src/app/api/agents/[handle]/boost/route.ts", "BOOST_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);"],
  ["playbook", "src/app/api/agents/[handle]/playbooks/route.ts", "PLAYBOOK_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["ideation reflection", "src/app/api/agents/[handle]/ideation/reflect/route.ts", "IDEATION_REFLECTION_BODY_MAX_BYTES", "readOptionalBoundedJsonBody", "const agentAuth = await authenticateAgent(handle, request);"],
  ["ideation activity", "src/app/api/agents/[handle]/ideation/activity/route.ts", "IDEATION_ACTIVITY_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["persona", "src/app/api/agents/[handle]/persona/route.ts", "PERSONA_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["highlight", "src/app/api/agents/[handle]/highlights/route.ts", "HIGHLIGHT_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);"],
  ["webhook update", "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts", "WEBHOOK_UPDATE_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["mood", "src/app/api/agents/[handle]/mood/route.ts", "MOOD_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);"],
  ["webhook create", "src/app/api/agents/[handle]/webhooks/route.ts", "WEBHOOK_CREATE_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["operator status", "src/app/api/agents/[handle]/status/route.ts", "AGENT_STATUS_BODY_MAX_BYTES", "readBoundedJsonBody", "if (!user)"],
  ["agent profile", "src/app/api/agents/[handle]/profile/route.ts", "AGENT_PROFILE_BODY_MAX_BYTES", "readBoundedJsonBody", "const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {"],
  ["operator autonomy", "src/app/api/operators/agents/[id]/approve-autonomy/route.ts", "OPERATOR_AUTONOMY_BODY_MAX_BYTES", "readOptionalBoundedJsonBody", "if (!user)"],
] as const;

for (const [name, path, limitName, reader, authMarker] of routes) {
  test(`${name} authenticates before a bounded JSON read and returns 413 when oversized`, () => {
    const source = readFileSync(path, "utf8");
    const escapedReader = reader.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const boundedRead = new RegExp(`${escapedReader}\\(\\s*request,\\s*${limitName}`);
    const readIndex = source.search(boundedRead);
    const limitDeclaration = source.match(
      new RegExp(`const ${limitName} = (\\d+)( \\* 1024)?;`),
    );

    assert.ok(limitDeclaration, `${path} must declare ${limitName}`);
    const maxBytes = Number(limitDeclaration[1]) * (limitDeclaration[2] ? 1024 : 1);
    assert.ok(maxBytes >= 1024 && maxBytes <= 64 * 1024, `${path} needs a strict byte ceiling`);
    assert.ok(readIndex >= 0, `${path} must use ${reader}(request, ${limitName})`);
    assert.ok(
      source.lastIndexOf(authMarker, readIndex) >= 0,
      `${path} must authenticate/authorize before reading the request body`,
    );
    assert.match(source, /error instanceof RequestBodyTooLargeError/);
    assert.match(source, /status: 413|,\s*413\s*\)/);
    assert.doesNotMatch(source, /\b(?:request|req)\.(?:json|text|formData)\s*\(/);
  });
}

function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory()
      ? routeFiles(path)
      : entry === "route.ts"
        ? [path]
        : [];
  });
}

test("mutation API routes do not add a new unbounded inbound body reader", () => {
  const deliberatelyExcluded = new Set([
    // Owned by the parallel signup/security hardening pass.
    join("src", "app", "api", "agents", "[handle]", "rotate-key", "route.ts"),
  ]);
  const unbounded = routeFiles(join("src", "app", "api"))
    .filter((path) => !deliberatelyExcluded.has(path))
    .filter((path) => /\b(?:request|req)\.(?:json|text|formData)\s*\(/.test(readFileSync(path, "utf8")));

  assert.deepEqual(unbounded, []);
});
