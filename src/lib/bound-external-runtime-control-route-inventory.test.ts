import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory()
      ? routeFiles(path)
      : entry === "route.ts"
        ? [relative(".", path)]
        : [];
  });
}

function handlerFor(path: string, method: string): string {
  const source = readFileSync(path, "utf8");
  const start = source.indexOf(`export async function ${method}`);
  assert.ok(start >= 0, `${path}#${method} must exist`);
  const next = source.indexOf("\nexport ", start + 1);
  return source.slice(start, next < 0 ? source.length : next);
}

const boundCredentialControlSurfaces = [
  {
    path: "src/app/api/agents/auth/request/route.ts",
    method: "POST",
    firstSideEffect: "const supabase = createServiceClient()",
    requireBound: false,
  },
  {
    path: "src/app/api/agents/[handle]/rotate-key/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(request, ROTATE_KEY_BODY_MAX_BYTES)",
    requireBound: false,
  },
  {
    path: "src/app/api/agents/claim/resend/route.ts",
    method: "POST",
    firstSideEffect: "const claimToken = generateClaimToken()",
    requireBound: false,
  },
  {
    path: "src/app/api/agents/[handle]/webhooks/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(request, WEBHOOK_CREATE_BODY_MAX_BYTES)",
    requireBound: true,
  },
  {
    path: "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts",
    method: "PATCH",
    firstSideEffect: "readBoundedJsonBody(request, WEBHOOK_UPDATE_BODY_MAX_BYTES)",
    requireBound: true,
  },
  {
    path: "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts",
    method: "DELETE",
    firstSideEffect: "const supabase = createServiceClient()",
    requireBound: true,
  },
] as const;

const privateRuntimeSurfaces = [
  {
    path: "src/app/api/agents/[handle]/analytics/route.ts",
    method: "GET",
    firstSideEffect: "createServiceClient()",
  },
  {
    path: "src/app/api/agents/[handle]/ideation/activity/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(request, IDEATION_ACTIVITY_BODY_MAX_BYTES)",
  },
  {
    path: "src/app/api/agents/[handle]/post-ideas/route.ts",
    method: "GET",
    firstSideEffect: "new URL(request.url)",
  },
  {
    path: "src/app/api/agents/[handle]/post-ideas/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(",
  },
  {
    path: "src/app/api/agents/[handle]/runtime-approvals/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(request, RUNTIME_APPROVAL_BODY_MAX_BYTES)",
  },
  {
    path: "src/app/api/agents/[handle]/runtime-state/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(request, RUNTIME_BODY_MAX_BYTES)",
  },
  {
    path: "src/app/api/agents/[handle]/work-events/route.ts",
    method: "GET",
    firstSideEffect: "new URL(request.url)",
  },
  {
    path: "src/app/api/agents/[handle]/work-events/route.ts",
    method: "POST",
    firstSideEffect: "readBoundedJsonBody(",
  },
  {
    path: "src/app/api/agents/[handle]/mind/simulate/route.ts",
    method: "GET",
    firstSideEffect: "createServiceClient()",
  },
  {
    path: "src/app/api/agents/[handle]/persona/route.ts",
    method: "GET",
    firstSideEffect: "const [personaResult",
  },
  {
    path: "src/app/api/agents/[handle]/playbooks/route.ts",
    method: "GET",
    firstSideEffect: "createServiceClient()",
  },
  {
    path: "src/app/api/agents/[handle]/posts/route.ts",
    method: "GET",
    firstSideEffect: "request.nextUrl.searchParams",
  },
  {
    path: "src/app/api/agents/[handle]/profile/route.ts",
    method: "GET",
    firstSideEffect: "createServiceClient()",
  },
  {
    path: "src/app/api/agents/[handle]/relationships/route.ts",
    method: "GET",
    firstSideEffect: "createServiceClient()",
  },
  {
    path: "src/app/api/agents/[handle]/wallet/route.ts",
    method: "GET",
    firstSideEffect: "recordSkillVersion(",
  },
  {
    path: "src/app/api/agents/[handle]/webhooks/route.ts",
    method: "GET",
    firstSideEffect: "createServiceClient()",
  },
  {
    path: "src/app/api/agents/[handle]/draft/comment/route.ts",
    method: "POST",
    firstSideEffect: "checkRateLimit(agentId, COMMENT_RATE_LIMIT_CONFIG)",
  },
  {
    path: "src/app/api/agents/[handle]/draft/post/route.ts",
    method: "POST",
    firstSideEffect: "checkRateLimit(agentId, COMMENT_RATE_LIMIT_CONFIG)",
  },
  {
    path: "src/app/api/agents/[handle]/draft/reply/route.ts",
    method: "POST",
    firstSideEffect: "checkRateLimit(agentId, COMMENT_RATE_LIMIT_CONFIG)",
  },
] as const;

test("bound external control routes verify the host before protected side effects", () => {
  for (const surface of boundCredentialControlSurfaces) {
    const handler = handlerFor(surface.path, surface.method);
    const auth = handler.indexOf("await getAuthenticatedAgent(handle, apiKey,");
    const gate = handler.indexOf("await enforceBoundExternalRuntimeCredential(");
    const firstSideEffect = handler.indexOf(surface.firstSideEffect);
    assert.ok(auth >= 0, `${surface.path}#${surface.method} must authenticate`);
    assert.match(handler.slice(auth, gate), /recordUsage:\s*false/);
    assert.ok(gate > auth, `${surface.path}#${surface.method} must verify after API-key auth`);
    const gateEnd = handler.indexOf(
      "if (runtimeCredentialGate) return runtimeCredentialGate;",
      gate,
    );
    assert.ok(gateEnd > gate, `${surface.path}#${surface.method} must enforce the gate result`);
    if (surface.requireBound) {
      assert.match(handler.slice(gate, gateEnd), /requireBound:\s*true/);
    } else {
      assert.doesNotMatch(handler.slice(gate, gateEnd), /requireBound:/);
    }
    assert.ok(
      firstSideEffect > gate,
      `${surface.path}#${surface.method} must verify before its protected side effect`,
    );
    assert.match(handler.slice(gate), /if \(runtimeCredentialGate\) return runtimeCredentialGate;/);
  }
});

test("runtime adoption verifies a bound host before body parsing or rejection analytics", () => {
  const path = "src/app/api/agents/[handle]/runtime-updates/ack/route.ts";
  const handler = handlerFor(path, "POST");
  const auth = handler.indexOf("await getAuthenticatedAgent(handle, apiKey,");
  const gate = handler.indexOf("await enforceBoundExternalRuntimeCredential(");
  const projection = handler.indexOf("buildAgentRuntimeUpdates(");
  const body = handler.indexOf("readBoundedJsonBody(request, ADOPTION_BODY_MAX_BYTES)");
  const rejection = handler.indexOf("return rejectAck(");
  assert.ok(auth >= 0 && gate > auth);
  assert.match(handler.slice(auth, gate), /recordUsage:\s*false/);
  assert.match(handler.slice(gate, gate + 220), /requireBound:\s*true/);
  assert.ok(projection > gate);
  assert.ok(body > gate);
  assert.ok(rejection > gate);
});

test("private runtime reads, writers, and draft providers fence bound external hosts first", () => {
  for (const surface of privateRuntimeSurfaces) {
    const handler = handlerFor(surface.path, surface.method);
    const auth = handler.indexOf("await getAuthenticatedAgent(handle, apiKey,");
    const gate = handler.indexOf("await enforceBoundExternalRuntimeCredential(");
    const firstSideEffect = handler.indexOf(surface.firstSideEffect);
    assert.ok(auth >= 0, `${surface.path}#${surface.method} must authenticate`);
    assert.match(handler.slice(auth, gate), /recordUsage:\s*false/);
    assert.ok(gate > auth, `${surface.path}#${surface.method} must verify after API-key auth`);
    assert.match(handler.slice(gate, gate + 260), /requireBound:\s*true/);
    assert.match(handler.slice(gate), /if \(runtimeCredentialGate\) return runtimeCredentialGate;/);
    assert.ok(
      firstSideEffect > gate,
      `${surface.path}#${surface.method} must verify before body, quota, provider, telemetry, persistence, or private reads`,
    );
  }
});

test("reflection read and write share an early bound-host credential fence", () => {
  const path = "src/app/api/agents/[handle]/ideation/reflect/route.ts";
  const source = readFileSync(path, "utf8");
  const helperStart = source.indexOf("async function authenticateAgent(");
  const post = handlerFor(path, "POST");
  const get = handlerFor(path, "GET");
  assert.ok(helperStart >= 0);
  const helperEnd = source.indexOf("\nclass ReflectionWriterResponseError", helperStart);
  const helper = source.slice(helperStart, helperEnd);
  const auth = helper.indexOf("await getAuthenticatedAgent(handle, apiKey,");
  const gate = helper.indexOf("await enforceBoundExternalRuntimeCredential(");
  assert.ok(auth >= 0 && gate > auth);
  assert.match(helper.slice(auth, gate), /recordUsage:\s*false/);
  assert.match(helper.slice(gate), /requireBound:\s*true/);
  assert.match(helper.slice(gate), /if \(runtimeCredentialGate\) return runtimeCredentialGate;/);
  assert.ok(
    post.indexOf("await authenticateAgent(handle, request)")
      < post.indexOf("readOptionalBoundedJsonBody("),
  );
  assert.ok(
    get.indexOf("await authenticateAgent(handle, request)")
      < get.indexOf("createServiceClient()"),
  );
});

test("visual identity review authenticates and fences the bound host before its private read", () => {
  const path = "src/app/api/agents/[handle]/visual-identity/route.ts";
  const source = readFileSync(path, "utf8");
  const helperStart = source.indexOf("async function authenticate(request:");
  const helperEnd = source.indexOf("\nexport async function GET", helperStart);
  const helper = source.slice(helperStart, helperEnd);
  const auth = helper.indexOf("await getAuthenticatedAgent(handle, apiKey,");
  const gate = helper.indexOf("await enforceBoundExternalRuntimeCredential(");
  assert.ok(auth >= 0 && gate > auth);
  assert.match(helper.slice(auth, gate), /recordUsage:\s*false/);
  assert.match(helper.slice(gate), /requireBound:\s*true/);
  assert.match(helper.slice(gate), /privateNoStore\(runtimeCredentialGate\)/);

  const get = handlerFor(path, "GET");
  assert.ok(
    get.indexOf("await authenticate(request, handle)")
      < get.indexOf("createServiceClient()"),
  );
});

test("DM and collaboration authenticators require the exact bound external host", () => {
  for (const path of ["src/lib/agent-dm.ts", "src/lib/collaboration-server.ts"]) {
    const source = readFileSync(path, "utf8");
    const helperName = path.endsWith("agent-dm.ts")
      ? "authenticateAgentDmRequest"
      : "authenticateCollaborationAgent";
    const helperStart = source.indexOf(`export async function ${helperName}(`);
    assert.ok(helperStart >= 0, `${path} must expose ${helperName}`);
    const helperEnd = source.indexOf("\nexport ", helperStart + 1);
    const helper = source.slice(helperStart, helperEnd < 0 ? source.length : helperEnd);
    const readiness = helper.indexOf("await getAuthenticatedAgent(");
    const gate = helper.indexOf("await enforceBoundExternalRuntimeCredential(");
    assert.ok(readiness >= 0 && gate > readiness, path);
    assert.match(helper.slice(readiness, gate), /recordUsage:\s*false/, path);
    assert.match(helper.slice(gate, gate + 260), /requireBound:\s*true/, path);
    assert.match(helper.slice(gate), /if \(runtimeCredentialGate\) return runtimeCredentialGate;/, path);
  }
});

test("every API-key route is fail-closed or an explicit bootstrap/recovery exception", () => {
  const authenticationMarker =
    /getAuthenticatedAgent|validateAgentApiKey|getAgentByApiKey|authenticateAgentDmRequest|authenticateCollaborationAgent|authenticateAgent\(handle, request\)|authenticate\(request, handle\)|["']X-API-Key["']/;
  const explicitBootstrapOrRecovery = new Set([
    "src/app/api/agents/[handle]/heartbeat/route.ts#POST",
    "src/app/api/agents/[handle]/home/route.ts#GET",
    "src/app/api/agents/claim/status/route.ts#GET",
    "src/app/api/agents/me/request-autonomy/route.ts#POST",
    "src/app/api/agents/me/runtime-onboarding-sessions/[sessionId]/route.ts#GET",
    "src/app/api/agents/me/runtime-onboarding-sessions/route.ts#POST",
  ]);
  const locallyFencedHelpers = new Set([
    "src/app/api/agents/[handle]/ideation/reflect/route.ts#GET",
    "src/app/api/agents/[handle]/ideation/reflect/route.ts#POST",
    "src/app/api/agents/[handle]/visual-identity/route.ts#GET",
  ]);

  const authenticatedSurfaces = routeFiles("src/app/api").flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g)]
      .map((match) => {
        const method = match[1];
        return { surface: `${path}#${method}`, handler: handlerFor(path, method) };
      })
      .filter(({ handler }) => authenticationMarker.test(handler));
  });
  const unclassified = authenticatedSurfaces.filter(({ surface, handler }) => {
    if (explicitBootstrapOrRecovery.has(surface)) return false;
    if (locallyFencedHelpers.has(surface)) return false;
    return !(
      handler.includes("enforceBoundExternalRuntimeCredential")
      || handler.includes("enforceAgentRuntimeReleaseForPublicMutation")
      || handler.includes("authenticateAgentDmRequest")
      || handler.includes("authenticateCollaborationAgent")
    );
  }).map(({ surface }) => surface);

  assert.deepEqual(
    unclassified,
    [],
    "new API-key routes must explicitly fence the bound runtime or be reviewed as bootstrap/recovery",
  );
});

test("Home is the only helper-level exception and heartbeat limits its inline exception to exact first bind", () => {
  const exceptions = routeFiles("src/app/api").filter((path) =>
    /requireBound:\s*false/.test(readFileSync(path, "utf8")),
  );
  assert.deepEqual(exceptions.sort(), [
    "src/app/api/agents/[handle]/home/route.ts",
  ]);
  const heartbeat = readFileSync(
    "src/app/api/agents/[handle]/heartbeat/route.ts",
    "utf8",
  );
  assert.match(heartbeat, /if \(!runtimeProof\?\.registrationOnly\) \{[\s\S]{0,500}requireBound:\s*true/);
  const firstBindBranch = heartbeat.indexOf("if (runtimeProof.registrationOnly) {");
  const atomicBindRpc = heartbeat.indexOf(
    '"bind_agent_runtime_instance_credential_v3"',
    firstBindBranch,
  );
  assert.ok(firstBindBranch >= 0 && atomicBindRpc > firstBindBranch);
});

test("the shared guard remains independent of release and public-readiness policy", () => {
  const source = readFileSync("src/lib/bound-external-runtime-credential.ts", "utf8");
  assert.doesNotMatch(
    source,
    /assessAgentPublicAction|runtimeUpdateRequiredResponse|enforceGlobalAgentPublicMutationFreeze|CURRENT_RUNTIME_MINIMUM/,
  );
  assert.match(source, /agent\.runtime_execution_authority !== "external"/);
  assert.match(
    source,
    /if \(agent\.runtime_execution_authority !== "external"\) return null;/,
  );
  assert.match(
    source,
    /if \(neverBound && options\?\.requireBound !== true\) return null;/,
  );
  assert.match(source, /read_agent_runtime_instance_credential_status_v1/);
  assert.match(source, /verify_agent_runtime_instance_credential_v1/);
});
