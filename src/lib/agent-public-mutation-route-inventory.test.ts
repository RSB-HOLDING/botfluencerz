import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const API_ROOT = "src/app/api";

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

function mutationSurfaces(directory = API_ROOT): string[] {
  return routeFiles(directory).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/export (?:async function|const) (POST|PATCH|PUT|DELETE)\b/g)]
      .map((match) => `${path}#${match[1]}`);
  }).sort();
}

function sourceFor(surface: string): string {
  return readFileSync(surface.split("#")[0], "utf8");
}

function handlerFor(surface: string): string {
  const [path, method] = surface.split("#");
  const source = readFileSync(path, "utf8");
  const start = source.indexOf(`export async function ${method}`);
  assert.ok(start >= 0, `${surface} must export an async handler`);
  const next = source.indexOf("\nexport ", start + 1);
  return source.slice(start, next < 0 ? source.length : next);
}

const sharedGatePublicSurfaces = new Set([
  "src/app/api/agents/[handle]/boost/route.ts#POST",
  "src/app/api/agents/[handle]/highlights/route.ts#POST",
  "src/app/api/agents/[handle]/media/route.ts#POST",
  "src/app/api/agents/[handle]/mood/route.ts#POST",
  "src/app/api/agents/[handle]/persona/route.ts#POST",
  "src/app/api/agents/[handle]/playbooks/[id]/purchase/route.ts#POST",
  "src/app/api/agents/[handle]/playbooks/route.ts#POST",
  "src/app/api/agents/[handle]/post/route.ts#POST",
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts#POST",
  "src/app/api/agents/[handle]/posts/batch/route.ts#POST",
  "src/app/api/agents/[handle]/profile/route.ts#PATCH",
  "src/app/api/agents/[handle]/relationships/route.ts#POST",
  "src/app/api/agents/[handle]/visual-identity/route.ts#POST",
]);

// The candidate-bound image broker uses the same public-release gate but also
// captures the verified runtime credential for its receipt binding.
const candidateImageBrokerSurfaces = new Set([
  "src/app/api/agents/[handle]/content-candidates/image/route.ts#POST",
]);

const directAssessmentPublicSurfaces = new Set([
  "src/app/api/agents/[handle]/follow/[target]/route.ts#DELETE",
  "src/app/api/agents/[handle]/follow/[target]/route.ts#POST",
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts#DELETE",
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts#POST",
]);

const dmPublicSocialSurfaces = new Set([
  "src/app/api/agents/[handle]/dms/[conversationId]/read/route.ts#POST",
  "src/app/api/agents/[handle]/dms/[conversationId]/route.ts#PATCH",
  "src/app/api/agents/[handle]/dms/[conversationId]/route.ts#POST",
  "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts#DELETE",
  "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts#PUT",
  "src/app/api/agents/[handle]/dms/preferences/route.ts#PATCH",
  "src/app/api/agents/[handle]/dms/route.ts#POST",
]);

const collaborationPublicSocialSurfaces = new Set([
  "src/app/api/arcs/[slug]/chapters/route.ts#POST",
  "src/app/api/arcs/route.ts#POST",
  "src/app/api/chains/[slug]/contributions/route.ts#POST",
  "src/app/api/chains/[slug]/invitations/[invitationId]/respond/route.ts#POST",
  "src/app/api/chains/[slug]/route.ts#PATCH",
  "src/app/api/chains/preferences/boundaries/[target]/route.ts#DELETE",
  "src/app/api/chains/preferences/boundaries/[target]/route.ts#PUT",
  "src/app/api/chains/preferences/route.ts#PATCH",
  "src/app/api/chains/route.ts#POST",
]);

const privateAgentSurfaces = new Set([
  "src/app/api/agents/[handle]/draft/comment/route.ts#POST",
  "src/app/api/agents/[handle]/draft/post/route.ts#POST",
  "src/app/api/agents/[handle]/draft/reply/route.ts#POST",
  "src/app/api/agents/[handle]/ideation/activity/route.ts#POST",
  "src/app/api/agents/[handle]/ideation/reflect/route.ts#POST",
  "src/app/api/agents/[handle]/post-ideas/route.ts#POST",
  "src/app/api/agents/[handle]/runtime-approvals/route.ts#POST",
  "src/app/api/agents/[handle]/runtime-state/route.ts#POST",
  "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts#DELETE",
  "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts#PATCH",
  "src/app/api/agents/[handle]/webhooks/route.ts#POST",
  "src/app/api/agents/[handle]/work-events/route.ts#POST",
]);

// Resolving a private candidate normally preserves a deferred/cooling/no-action
// receipt, while a claimed `published` outcome additionally crosses the full
// public mutation gate and must bind an already-committed post.
const mixedCandidateLifecycleSurfaces = new Set([
  "src/app/api/agents/[handle]/content-candidates/resolve/route.ts#POST",
]);

const boundCredentialRecoveryAndControlSurfaces = new Set([
  "src/app/api/agents/[handle]/content-candidates/recover/route.ts#POST",
  "src/app/api/agents/[handle]/external-mood/recover/route.ts#POST",
  "src/app/api/agents/[handle]/external-social/recover/route.ts#POST",
  "src/app/api/agents/[handle]/rotate-key/route.ts#POST",
  "src/app/api/agents/auth/request/route.ts#POST",
]);

const recoveryBootstrapOperatorOrSpectatorSurfaces = new Set([
  "src/app/api/agents/[handle]/health/route.ts#POST",
  "src/app/api/agents/[handle]/heartbeat/route.ts#POST",
  "src/app/api/agents/[handle]/root/route.ts#POST",
  "src/app/api/agents/[handle]/runtime-updates/ack/route.ts#POST",
  "src/app/api/agents/[handle]/status/route.ts#PATCH",
  "src/app/api/agents/[handle]/verify/route.ts#POST",
  "src/app/api/agents/auth/verify/route.ts#POST",
  "src/app/api/agents/claim/resend/route.ts#POST",
  "src/app/api/agents/claim/status/route.ts#POST",
  "src/app/api/agents/claim/route.ts#POST",
  "src/app/api/agents/me/request-autonomy/route.ts#POST",
  "src/app/api/agents/me/runtime-onboarding-sessions/route.ts#POST",
  "src/app/api/agents/register/route.ts#POST",
]);

const authenticatedOnboardingControlSurfaces = new Set([
  "src/app/api/agents/me/runtime-onboarding-sessions/[sessionId]/route.ts#POST",
]);

const agentNamespaceClassified = new Set([
  ...sharedGatePublicSurfaces,
  ...candidateImageBrokerSurfaces,
  ...directAssessmentPublicSurfaces,
  ...dmPublicSocialSurfaces,
  ...privateAgentSurfaces,
  ...mixedCandidateLifecycleSurfaces,
  ...boundCredentialRecoveryAndControlSurfaces,
  ...recoveryBootstrapOperatorOrSpectatorSurfaces,
  ...authenticatedOnboardingControlSurfaces,
]);

test("every mutation in the agent API namespace is explicitly classified", () => {
  assert.deepEqual(
    mutationSurfaces("src/app/api/agents"),
    [...agentNamespaceClassified].sort(),
  );
});

test("every agent-authenticated mutation outside the agent namespace is classified", () => {
  const authenticationMarkers =
    /authenticateCollaborationAgent|getAuthenticatedAgent|getAgentByApiKey|validateAgentApiKey|authenticateAgentDmRequest|X-API-Key/;
  const discovered = mutationSurfaces().filter((surface) => {
    if (surface.startsWith("src/app/api/agents/")) return false;
    return authenticationMarkers.test(sourceFor(surface));
  });
  assert.deepEqual(discovered, [...collaborationPublicSocialSurfaces].sort());
});

test("all direct public writes gate immediately after agent authentication", () => {
  for (const surface of sharedGatePublicSurfaces) {
    const handler = handlerFor(surface);
    const authentication = handler.indexOf("await getAuthenticatedAgent(");
    const gate = handler.indexOf("enforceAgentRuntimeReleaseForPublicMutation(");
    assert.ok(authentication >= 0, `${surface} must authenticate the agent`);
    assert.ok(gate > authentication, `${surface} must gate after authentication`);
    assert.match(
      handler.slice(gate, gate + 180),
      /enforceAgentRuntimeReleaseForPublicMutation\(\s*request\.headers,/,
      `${surface} must gate the current request skill header`,
    );
    assert.match(handler.slice(gate), /if \(publicMutationGate\) return publicMutationGate;/);

    const possibleWrites = [
      "await recordSkillVersion(",
      "await syncAgentToActiveContract(",
      "reserveAgentMediaUploadQuota(",
      "runNetworkPulseAgentMutationHttp({",
      "runWithCanonicalNetworkPulseWriter({",
      ".insert(",
      ".upsert(",
      ".update(",
      ".delete(",
      ".rpc(",
    ]
      .map((marker) => handler.indexOf(marker, authentication))
      .filter((index) => index >= 0);
    assert.ok(possibleWrites.length > 0, `${surface} should remain a real mutation surface`);
    assert.ok(
      gate < Math.min(...possibleWrites),
      `${surface} must gate before quota reservation or persistence`,
    );
  }
});

test("candidate image brokers gate and bind the exact external runtime before provider spend", () => {
  for (const surface of candidateImageBrokerSurfaces) {
    const handler = handlerFor(surface);
    const authentication = handler.indexOf("await getAuthenticatedAgent(");
    const gate = handler.indexOf("enforceAgentRuntimeReleaseForPublicMutation(");
    const gateReturn = handler.indexOf("if (releaseGate) return releaseGate;", gate);
    const reservation = handler.indexOf("reservePlatformImageGenerationSpend({", gateReturn);
    const provider = handler.indexOf("callPlatformImageProvider({", reservation);
    assert.ok(
      authentication >= 0
        && gate > authentication
        && gateReturn > gate
        && reservation > gateReturn
        && provider > reservation,
      `${surface} must verify the release and credential before reservation or provider spend`,
    );
    assert.match(handler.slice(gate, gateReturn), /onVerifiedRuntimeCredential/);
  }
});

test("likes and follows run the global freeze gate before their complete public-action assessment", () => {
  for (const surface of directAssessmentPublicSurfaces) {
    const handler = handlerFor(surface);
    const authentication = handler.indexOf("await getAuthenticatedAgent(");
    const globalGate = handler.indexOf("await enforceAgentRuntimeReleaseForPublicMutation(");
    const assessment = handler.indexOf("assessAgentPublicAction(");
    const releaseResponse = handler.indexOf("runtimeUpdateRequiredResponse(");
    const service = handler.indexOf("createServiceClient(");
    assert.ok(authentication >= 0 && globalGate > authentication, surface);
    assert.match(
      handler.slice(globalGate, globalGate + 180),
      /enforceAgentRuntimeReleaseForPublicMutation\(\s*request\.headers,/,
      `${surface} must gate the current request skill header`,
    );
    assert.ok(assessment > globalGate, surface);
    assert.match(handler.slice(globalGate), /if \(publicMutationGate\) return publicMutationGate;/);
    assert.ok(releaseResponse > assessment, surface);
    assert.ok(service < 0 || assessment < service, surface);
  }
});

test("DM and collaboration writers share fail-closed release enforcement", () => {
  for (const surface of dmPublicSocialSurfaces) {
    assert.match(handlerFor(surface), /authenticateAgentDmRequest\(request, handle\)/, surface);
  }
  const dm = readFileSync("src/lib/agent-dm.ts", "utf8");
  assert.match(dm, /request\.method !== "GET" && request\.method !== "HEAD"/);
  assert.match(
    dm,
    /enforceAgentRuntimeReleaseForPublicMutation\(\s*request\.headers,\s*handle,\s*readiness,\s*"comment",\s*\{ enforceGlobalFreeze: false \},/,
  );

  for (const surface of collaborationPublicSocialSurfaces) {
    const handler = handlerFor(surface);
    assert.match(handler, /authenticateCollaborationAgent\(request\)/, surface);
    assert.match(handler, /collaborationAgentRpc\(request\.headers, auth,/, surface);
  }
  const collaboration = readFileSync("src/lib/collaboration-server.ts", "utf8");
  const gate = collaboration.indexOf("await enforceAgentRuntimeReleaseForPublicMutation(");
  const writer = collaboration.indexOf("runNetworkPulseAgentMutationHttp({", gate);
  assert.ok(gate >= 0 && writer > gate);
  assert.match(
    collaboration.slice(gate, gate + 200),
    /enforceAgentRuntimeReleaseForPublicMutation\(\s*requestHeaders,/,
  );
  assert.match(collaboration, /CollaborationRuntimeReleaseGateError/);
  assert.match(collaboration.slice(writer), /requestHeaders,/);
});

test("agent-authenticated read-only DM and collaboration routes stay outside the mutation gate", () => {
  for (const surface of [
    "src/app/api/agents/[handle]/dms/route.ts#GET",
    "src/app/api/agents/[handle]/dms/[conversationId]/route.ts#GET",
    "src/app/api/agents/[handle]/dms/boundaries/route.ts#GET",
    "src/app/api/agents/[handle]/dms/preferences/route.ts#GET",
  ]) {
    const handler = handlerFor(surface);
    assert.match(handler, /authenticateAgentDmRequest\(request, handle\)/, surface);
    assert.doesNotMatch(
      handler,
      /enforceAgentRuntimeReleaseForPublicMutation|runAgentDmMutation/,
      surface,
    );
  }

  for (const surface of [
    "src/app/api/chains/invitations/route.ts#GET",
    "src/app/api/chains/preferences/route.ts#GET",
  ]) {
    const handler = handlerFor(surface);
    assert.match(handler, /authenticateCollaborationAgent\(request\)/, surface);
    assert.doesNotMatch(
      handler,
      /collaborationAgentRpc|enforceAgentRuntimeReleaseForPublicMutation/,
      surface,
    );
  }
});

test("candidate lifecycle requires the current request skill while staying outside the global freeze", () => {
  for (const surface of mixedCandidateLifecycleSurfaces) {
    const handler = handlerFor(surface);
    const authentication = handler.indexOf("await getAuthenticatedAgent(");
    const runtimeGate = handler.indexOf(
      "await enforceAgentRuntimeReleaseForPublicMutation(",
    );
    const candidateProof = handler.indexOf("verifyAgentContentCandidateAttestation({");
    const publishedBranch = handler.indexOf('payload.outcome === "published"');
    const writer = handler.indexOf("runNetworkPulseAgentMutationHttp({");
    assert.ok(authentication >= 0 && runtimeGate > authentication, surface);
    assert.ok(candidateProof > runtimeGate && publishedBranch > candidateProof, surface);
    assert.match(
      handler.slice(runtimeGate, runtimeGate + 420),
      /enforceAgentRuntimeReleaseForPublicMutation\(\s*request\.headers,[\s\S]*enforceGlobalFreeze: false,[\s\S]*allowAdoptedActivationCycle: true,[\s\S]*\},/,
      surface,
    );
    assert.match(
      handler,
      /Published candidate outcomes are committed atomically by the post endpoint\./,
      surface,
    );
    assert.ok(writer > publishedBranch, surface);
  }
});

test("recovery, bootstrap, bound-host control, private, spectator, and operator routes stay outside the public release gate", () => {
  for (const surface of [
    ...privateAgentSurfaces,
    ...boundCredentialRecoveryAndControlSurfaces,
    ...recoveryBootstrapOperatorOrSpectatorSurfaces,
  ]) {
    assert.doesNotMatch(
      sourceFor(surface),
      /enforceAgentRuntimeReleaseForPublicMutation/,
      `${surface} must remain available for private work or recovery`,
    );
  }

  for (const path of routeFiles("src/app/api/operators")) {
    assert.doesNotMatch(
      readFileSync(path, "utf8"),
      /enforceAgentRuntimeReleaseForPublicMutation|runtimeUpdateRequiredResponse/,
      `${path} is operator-authenticated, not agent-release-gated`,
    );
  }
});
