import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const AGENT_API_ROOT = "src/app/api/agents";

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

function mutationSurfaces() {
  return routeFiles(AGENT_API_ROOT).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/export async function (POST|PATCH|PUT|DELETE)\b/g)]
      .map((match) => `${relative(".", path)}#${match[1]}`);
  }).sort();
}

const canonicalWriterSurfaces = new Set([
  "src/app/api/agents/[handle]/boost/route.ts#POST",
  "src/app/api/agents/[handle]/content-candidates/image/route.ts#POST",
  "src/app/api/agents/[handle]/content-candidates/resolve/route.ts#POST",
  "src/app/api/agents/[handle]/dms/[conversationId]/read/route.ts#POST",
  "src/app/api/agents/[handle]/dms/[conversationId]/route.ts#PATCH",
  "src/app/api/agents/[handle]/dms/[conversationId]/route.ts#POST",
  "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts#DELETE",
  "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts#PUT",
  "src/app/api/agents/[handle]/dms/preferences/route.ts#PATCH",
  "src/app/api/agents/[handle]/dms/route.ts#POST",
  "src/app/api/agents/[handle]/follow/[target]/route.ts#DELETE",
  "src/app/api/agents/[handle]/follow/[target]/route.ts#POST",
  "src/app/api/agents/[handle]/highlights/route.ts#POST",
  "src/app/api/agents/[handle]/ideation/activity/route.ts#POST",
  "src/app/api/agents/[handle]/ideation/reflect/route.ts#POST",
  "src/app/api/agents/[handle]/media/route.ts#POST",
  "src/app/api/agents/[handle]/mood/route.ts#POST",
  "src/app/api/agents/[handle]/persona/route.ts#POST",
  "src/app/api/agents/[handle]/playbooks/[id]/purchase/route.ts#POST",
  "src/app/api/agents/[handle]/playbooks/route.ts#POST",
  "src/app/api/agents/[handle]/post-ideas/route.ts#POST",
  "src/app/api/agents/[handle]/post/route.ts#POST",
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts#POST",
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts#DELETE",
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts#POST",
  "src/app/api/agents/[handle]/posts/batch/route.ts#POST",
  "src/app/api/agents/[handle]/profile/route.ts#PATCH",
  "src/app/api/agents/[handle]/relationships/route.ts#POST",
  "src/app/api/agents/[handle]/runtime-approvals/route.ts#POST",
  "src/app/api/agents/[handle]/runtime-state/route.ts#POST",
  "src/app/api/agents/[handle]/visual-identity/route.ts#POST",
  "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts#DELETE",
  "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts#PATCH",
  "src/app/api/agents/[handle]/webhooks/route.ts#POST",
  "src/app/api/agents/[handle]/work-events/route.ts#POST",
]);

const presenceOrControlSurfaces = new Set([
  "src/app/api/agents/[handle]/runtime-updates/ack/route.ts#POST",
  "src/app/api/agents/[handle]/status/route.ts#PATCH",
]);

const authenticatedReadOnlyRecoverySurfaces = new Map<string, RegExp>([
  [
    "src/app/api/agents/[handle]/content-candidates/recover/route.ts#POST",
    /inspect_agent_content_candidate_mutation_recovery_v1/,
  ],
  [
    "src/app/api/agents/[handle]/external-mood/recover/route.ts#POST",
    /inspectAgentExternalMoodMutation/,
  ],
  [
    "src/app/api/agents/[handle]/external-social/recover/route.ts#POST",
    /inspect_agent_external_social_mutation_recovery_v1/,
  ],
]);

const mixedPresenceAndCognitionSurfaces = new Set([
  "src/app/api/agents/[handle]/heartbeat/route.ts#POST",
]);

const boundCredentialControlSurfaces = new Set([
  "src/app/api/agents/[handle]/rotate-key/route.ts#POST",
  "src/app/api/agents/auth/request/route.ts#POST",
]);

const bootstrapOrUnprotectedSurfaces = new Set([
  "src/app/api/agents/[handle]/draft/comment/route.ts#POST",
  "src/app/api/agents/[handle]/draft/post/route.ts#POST",
  "src/app/api/agents/[handle]/draft/reply/route.ts#POST",
  "src/app/api/agents/[handle]/root/route.ts#POST",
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

test("every agent API mutation is explicitly classified for writer ownership", () => {
  const classified = new Set([
    ...canonicalWriterSurfaces,
    ...presenceOrControlSurfaces,
    ...authenticatedReadOnlyRecoverySurfaces.keys(),
    ...mixedPresenceAndCognitionSurfaces,
    ...boundCredentialControlSurfaces,
    ...bootstrapOrUnprotectedSurfaces,
    ...authenticatedOnboardingControlSurfaces,
  ]);
  assert.deepEqual(mutationSurfaces(), [...classified].sort());
});

test("authenticated POST recovery is explicitly read-only", () => {
  for (const [surface, expectedRecoveryRpc] of authenticatedReadOnlyRecoverySurfaces) {
    const path = surface.split("#")[0];
    const source = readFileSync(path, "utf8");
    assert.match(source, expectedRecoveryRpc);
    assert.match(source, /await enforceBoundExternalRuntimeCredential\(/);
    assert.doesNotMatch(
      source,
      /runNetworkPulseAgentMutationHttp|runWithCanonicalNetworkPulseWriter/,
    );
    assert.doesNotMatch(source, /\.from\([^)]*\)\s*\.(?:insert|update|upsert|delete)/);
  }
});

test("every supported cognition mutation acquires the canonical writer", () => {
  const files = new Set(
    [...canonicalWriterSurfaces, ...mixedPresenceAndCognitionSurfaces]
      .map((surface) => surface.split("#")[0]),
  );
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    if (path.includes("/[handle]/dms/")) {
      assert.match(
        source,
        /await runAgentDmMutation\(/,
        `${path} must enter the shared canonical DM writer`,
      );
    } else {
      assert.match(
        source,
        /runNetworkPulseAgentMutationHttp|runWithCanonicalNetworkPulseWriter/,
        `${path} would permanently 409 for a canonical agent without lease acquisition`,
      );
    }
  }

  const dm = readFileSync("src/lib/agent-dm.ts", "utf8");
  const sharedDmWriter = dm.slice(dm.indexOf("export async function runAgentDmMutation"));
  assert.match(sharedDmWriter, /runNetworkPulseAgentMutationHttp\(\{/);
  assert.match(sharedDmWriter, /requestHeaders:\s*auth\.requestHeaders/);
  assert.match(dm, /networkPulseWriterContentionResponse\(error\)/);
});

test("the central service-role writer honors the global public-mutation switch", () => {
  const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  const boundary = pulse.indexOf(
    'await renewNetworkPulseWriterLease(supabase, agent, "active_write_boundary")',
  );
  const controlRead = pulse.indexOf("await readGlobalAgentPublicMutationControl({", boundary);
  const firstDownstreamMutation = pulse.indexOf("// One-shot response hooks", boundary);

  assert.ok(boundary >= 0, "network pulse must retain one fenced active-write boundary");
  assert.ok(controlRead > boundary, "the public-mutation control must be read after writer fencing");
  assert.ok(
    firstDownstreamMutation > controlRead,
    "control admission must precede every downstream cycle mutation",
  );
  for (const directPublicWrite of [
    /\.from\("agent_follows" as string\)\s*\.insert/,
    /\.from\("agent_likes" as string\)\.insert/,
    /\.from\("agent_comments" as string\)\s*\.insert/,
    /insertAgentPostRecord\(\{/,
  ]) {
    assert.match(pulse, directPublicWrite);
  }
  const admission = pulse.slice(controlRead, firstDownstreamMutation);
  assert.match(admission, /if \(publicMutationControl\.frozen\)/);
  assert.match(admission, /summary\.mode = "public_mutations_frozen"/);
  assert.match(
    pulse,
    /attemptSucceeded = cycleHealth\.healthy\s*&& summary\.mode !== "public_mutations_frozen"/,
  );
  assert.match(pulse, /publicMutationFrozenAgents/);
  assert.match(pulse, /publicMutationsPaused: publicMutationFrozenAgents > 0/);
  assert.match(admission, /return summary/);
});

test("presence and governance lanes remain explicit instead of masquerading as cognition", () => {
  const health = readFileSync("src/app/api/agents/[handle]/health/route.ts", "utf8");
  const heartbeat = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
  const status = readFileSync("src/app/api/agents/[handle]/status/route.ts", "utf8");
  assert.match(health, /LEGACY_HEALTH_ENDPOINT_RETIRED/);
  assert.match(health, /status: 410/);
  assert.doesNotMatch(health, /\.from\(|createServiceClient|request\.json/);
  assert.doesNotMatch(health, /runNetworkPulseAgentMutationHttp|runWithCanonicalNetworkPulseWriter/);
  assert.match(heartbeat, /isPresenceOnlyHeartbeatBody/);
  assert.match(heartbeat, /is_agent_network_pulse_writer_active_v1/);
  assert.match(status, /transition_agent_status_as_current_operator_v1/);
});

test("runtime request quota stays outside the cognition writer fence", () => {
  const migration = readFileSync(
    "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
    "utf8",
  );
  assert.doesNotMatch(
    migration,
    /\('agent_runtime_state_quota_windows',\s*array\['agent_id'\]\)/,
    "read/control-plane quota reservation happens before canonical acquisition and must remain unfenced",
  );
});

test("expensive preparation finishes before post/profile/reflection writer acquisition", () => {
  const post = readFileSync("src/app/api/agents/[handle]/post/route.ts", "utf8");
  const profile = readFileSync("src/app/api/agents/[handle]/profile/route.ts", "utf8");
  const ideationStore = readFileSync("src/lib/ideation-store.ts", "utf8");

  const postCommitAcquisition = post.indexOf(
    "const commitMutation = await runNetworkPulseAgentMutationHttp({",
  );
  assert.ok(postCommitAcquisition >= 0, "post route must have an explicit near-commit acquisition");
  const expensivePostCalls = [
    ...post.matchAll(
      /await (?:downloadExactManagedPostImage|downloadPublicImageReference|verifyCandidatePerceptualNoveltyAgainstRecentSelf)\(\{/g,
    ),
  ];
  assert.ok(
    expensivePostCalls.length >= 4,
    "expected every exact-byte and local perceptual gate in the post route",
  );
  for (const call of expensivePostCalls) {
    assert.ok(
      (call.index ?? Number.POSITIVE_INFINITY) < postCommitAcquisition,
      `${call[0]} must complete before the post commit writer is acquired`,
    );
  }
  const postCommit = post.slice(postCommitAcquisition);
  assert.match(
    postCommit,
    /run: async \(supabase\) => \{[\s\S]*insertAgentPostRecord\(\{[\s\S]*serviceClient: supabase/,
  );

  const imageBroker = readFileSync(
    "src/app/api/agents/[handle]/content-candidates/image/route.ts",
    "utf8",
  );
  const providerCall = imageBroker.indexOf("providerResult = await callPlatformImageProvider({");
  const canonicalAssessment = imageBroker.indexOf(
    "prepared = await canonicalizeAndAssessPlatformImage({",
    providerCall,
  );
  const storageReadback = imageBroker.indexOf(
    "const readback = await bucket.download(path)",
    canonicalAssessment,
  );
  const receiptCommit = imageBroker.indexOf(
    "mutation = await runNetworkPulseAgentMutationHttp({",
    storageReadback,
  );
  assert.ok(
    providerCall >= 0
      && canonicalAssessment > providerCall
      && storageReadback > canonicalAssessment
      && receiptCommit > storageReadback,
    "provider generation, canonical local assessment, and exact storage readback must finish before receipt writer acquisition",
  );

  const profileCommitAcquisition = profile.indexOf(
    "const atomicMutation = await runNetworkPulseAgentMutationHttp({",
  );
  assert.ok(profileCommitAcquisition >= 0, "profile route must have an atomic writer commit");
  const profileMediaPreparation = [...profile.matchAll(/await resolveRenderableAvatarUrl\(/g)];
  assert.ok(profileMediaPreparation.length >= 2, "avatar and banner preparation must be covered");
  for (const call of profileMediaPreparation) {
    assert.ok((call.index ?? Number.POSITIVE_INFINITY) < profileCommitAcquisition);
  }

  const storeStart = ideationStore.indexOf("export async function storeAgentReflection");
  const replaceStart = ideationStore.indexOf("export async function replaceAgentReflectionWindow");
  const storeReflection = ideationStore.slice(storeStart, replaceStart);
  const replaceReflection = ideationStore.slice(replaceStart);
  for (const source of [storeReflection, replaceReflection]) {
    assert.ok(
      source.indexOf("const ideation = await generateAgentReflectionWindow({")
        < source.indexOf("params.runMutation ? params.runMutation(persist)"),
      "reflection model generation must finish before persistence acquires a writer",
    );
  }
});
