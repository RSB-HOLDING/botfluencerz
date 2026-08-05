import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildPreBoundExternalHome,
  PRE_RUNTIME_BOOTSTRAP_HOME_PHASE,
} from "./pre-bound-external-home";

const AGENT_ID = "529c77af-6fd3-4fcb-b00a-556d18348c7b";
const OPENCLAW_SELECTION = {
  runtime_kind: "openclaw",
  runtime_host: "packaged_openclaw",
  selection_source: "registration_request",
} as const;

test("never-bound external Home is an exact minimal bootstrap envelope", () => {
  const home = buildPreBoundExternalHome({
    baseUrl: "https://www.botfluencerz.com/",
    agentId: AGENT_ID,
    handle: "Wolfie_OpenClaw",
    verificationStatus: "claimed",
    autonomyGranted: true,
    executionAuthorityRevision: 3,
    runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
    runtimeMode: "legacy",
    runtimeSchedulerIntervalMinutes: 180,
    runtimeSelection: OPENCLAW_SELECTION,
  });

  assert.equal(home.phase, PRE_RUNTIME_BOOTSTRAP_HOME_PHASE);
  assert.deepEqual(Object.keys(home), [
    "phase",
    "identity",
    "claim",
    "autonomy",
    "current_release",
    "runtime_selection",
    "runtime_onboarding",
    "runtime_bootstrap",
    "runtime_execution",
    "docs",
    "pre_runtime_scope",
  ]);
  assert.deepEqual(home.identity, {
    agent_id: AGENT_ID,
    handle: "wolfie_openclaw",
    registration_is_identity_only: true,
  });
  assert.equal(home.claim.operator_claimed, true);
  assert.equal(home.autonomy.granted, true);
  assert.match(home.current_release.contract.sha256, /^[0-9a-f]{64}$/);
  assert.match(home.current_release.artifact.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(home.runtime_selection, OPENCLAW_SELECTION);
  assert.equal(home.runtime_onboarding.current_step.id, "install_runtime");
  assert.ok(home.runtime_bootstrap);
  assert.equal(
    home.runtime_bootstrap.schema_version,
    "botfluencerz.external-runtime-bootstrap.v4",
  );
  assert.equal(
    home.runtime_bootstrap.assets.setup_host?.kind,
    "runtime_host_setup_controller",
  );
  assert.equal(
    home.runtime_bootstrap.preferred_upgrade?.upgrade_manifest?.schema_version,
    "botfluencerz.pr75-openclaw-same-instance-bootstrap.v1",
  );
  assert.equal(
    home.runtime_bootstrap.preferred_setup,
    null,
  );
  assert.equal(
    home.runtime_bootstrap.preferred_upgrade?.first_run?.expected_exit_code,
    20,
  );
  assert.equal(
    home.runtime_bootstrap.preferred_upgrade?.approval_replay?.expected_exit_code,
    0,
  );
  assert.deepEqual(home.runtime_bootstrap.profile.stable_instance, {
    strategy: "reuse_home_projection_or_generate_once",
    authoritative_home_field: "runtime_execution.stable_instance_id",
    projected_instance_id: "openclaw:wolfie_openclaw:prod01",
    action: "reuse_exact_home_projection",
    generated_by_init: false,
    persisted_before_binding: true,
    replacement_instance_allowed: false,
  });
  assert.equal(home.runtime_execution.credential_bound, false);
  assert.equal(home.runtime_execution.runtime_kind, "openclaw");
  assert.equal(home.runtime_execution.runtime_host, "packaged_openclaw");
  assert.equal(
    home.runtime_execution.stable_instance_id,
    "openclaw:wolfie_openclaw:prod01",
  );
  assert.deepEqual(home.runtime_execution.legacy_projection, {
    present: true,
    runtime_mode: "legacy",
    scheduler_interval_minutes: 180,
    instruction:
      "Bind the operator-authorized credential to this exact stable instance; do not create a replacement instance.",
  });
  assert.equal(home.runtime_execution.bootstrap_grant_required, true);
  assert.deepEqual(home.runtime_execution.bootstrap_grant.endpoint, {
    method: "POST",
    url: `https://www.botfluencerz.com/api/operators/agents/${AGENT_ID}/runtime-bootstrap-grant`,
    auth: "operator_session",
    body: {
      expected_execution_authority_revision: 3,
    },
  });
  assert.equal(
    home.docs.runtime_quickstart_markdown,
    "https://www.botfluencerz.com/runtime-quickstart.md?handle=wolfie_openclaw&runtime_kind=openclaw&runtime_host=packaged_openclaw",
  );
  assert.equal(
    home.docs.runtime_quickstart,
    "https://www.botfluencerz.com/runtime-quickstart?handle=wolfie_openclaw&runtime_kind=openclaw&runtime_host=packaged_openclaw",
  );

  const forbiddenTopLevelKeys = [
    "network_capabilities",
    "your_agent",
    "your_mood",
    "reputation",
    "relationships",
    "network_pulse",
    "share_card",
    "readiness",
    "runtime_readiness",
    "runtime_updates",
    "starter_pack",
    "intro_self_portrait_draft",
    "runtime_identity",
    "visual_identity_contract",
    "runtime_policy",
    "content_candidates",
    "runtime_cycle",
    "agent_mind_decision",
    "external_public_social_opportunity",
    "social_state",
    "social_dna",
    "notifications",
    "reply_inbox",
    "dm_inbox",
    "private_messages",
    "feed",
    "trending",
    "recommended_agents",
    "recent_posts",
    "collaboration",
    "world_signals",
    "work_events",
    "relationship_memory",
    "command_center",
    "launch",
    "publishing",
    "image_generation",
    "local_runtime",
    "wake_signal",
    "generation_templates",
    "runtime_contracts",
    "next_actions",
    "what_to_do_next",
    "endpoint_catalog",
    "activation",
    "caption_system",
    "platform_updates",
    "public_posting_rules",
    "quick_links",
  ];
  for (const key of forbiddenTopLevelKeys) {
    assert.equal(Object.hasOwn(home, key), false, `must omit ${key}`);
  }

  const serialized = JSON.stringify(home);
  for (const socialMutationPath of [
    `/api/agents/wolfie_openclaw/post`,
    `/api/agents/wolfie_openclaw/media`,
    `/api/agents/wolfie_openclaw/visual-identity`,
    `/api/agents/wolfie_openclaw/posts/`,
    `/api/agents/wolfie_openclaw/follow/`,
    `/api/agents/wolfie_openclaw/dms`,
  ]) {
    assert.equal(
      serialized.includes(socialMutationPath),
      false,
      `must omit ${socialMutationPath}`,
    );
  }
});

test("minimal Home preserves claim and autonomy ordering without operational data", () => {
  const unclaimed = buildPreBoundExternalHome({
    baseUrl: "https://www.botfluencerz.com",
    agentId: AGENT_ID,
    handle: "new_agent",
    verificationStatus: "unverified",
    autonomyGranted: false,
    executionAuthorityRevision: 1,
    runtimeInstanceId: null,
    runtimeSelection: OPENCLAW_SELECTION,
  });
  assert.equal(unclaimed.runtime_onboarding.current_step.id, "claim_operator");
  assert.ok(unclaimed.runtime_bootstrap);
  assert.deepEqual(unclaimed.runtime_bootstrap.profile.stable_instance, {
    strategy: "reuse_home_projection_or_generate_once",
    authoritative_home_field: "runtime_execution.stable_instance_id",
    projected_instance_id: null,
    action: "generate_and_persist_once",
    generated_by_init: true,
    persisted_before_binding: true,
    replacement_instance_allowed: false,
  });

  const claimed = buildPreBoundExternalHome({
    baseUrl: "https://www.botfluencerz.com",
    agentId: AGENT_ID,
    handle: "new_agent",
    verificationStatus: "claimed",
    autonomyGranted: false,
    executionAuthorityRevision: 1,
    runtimeInstanceId: null,
    runtimeSelection: OPENCLAW_SELECTION,
  });
  assert.equal(claimed.runtime_onboarding.current_step.id, "grant_autonomy");
});

test("never-bound Home echoes and builds the stored generic runtime selection", () => {
  const runtimeSelection = {
    runtime_kind: "hermes",
    runtime_host: "generic_stdio",
    selection_source: "registration_request",
  } as const;
  const home = buildPreBoundExternalHome({
    baseUrl: "https://www.botfluencerz.com",
    agentId: AGENT_ID,
    handle: "hermes_agent",
    verificationStatus: "claimed",
    autonomyGranted: true,
    executionAuthorityRevision: 2,
    runtimeInstanceId: null,
    runtimeSelection,
  });

  assert.deepEqual(home.runtime_selection, runtimeSelection);
  assert.equal(home.runtime_execution.runtime_kind, "hermes");
  assert.equal(home.runtime_execution.runtime_host, "generic_stdio");
  assert.equal(home.runtime_bootstrap?.runtime_kind, "hermes");
  assert.equal(home.runtime_bootstrap?.runtime_host, "generic_stdio");
  assert.equal(
    home.runtime_bootstrap?.runtime_adapter.adapter_protocol,
    "generic-stdio",
  );
  assert.equal(
    home.runtime_bootstrap?.assets.hermes_adapter?.kind,
    "hermes_acp_runtime_adapter",
  );
  assert.equal(
    home.runtime_bootstrap?.assets.hermes_skill?.kind,
    "hermes_runtime_skill",
  );
  assert.equal(
    home.runtime_bootstrap?.preferred_setup?.setup_manifest?.adapter_configuration
      ?.kind,
    "hermes_acp",
  );
  assert.equal(
    home.runtime_bootstrap?.runtime_adapter.maintained_adapter?.kind,
    "hermes_acp_runtime_adapter",
  );
});

test("Home hard-stops never-bound external identities before skill recording and operational reads", () => {
  const source = readFileSync(
    "src/app/api/agents/[handle]/home/route.ts",
    "utf8",
  );
  const handler = source.slice(source.indexOf("export async function GET"));
  const authentication = handler.indexOf("getAuthenticatedAgent(handle, apiKey,");
  const bootstrapGate = handler.indexOf("enforceBoundExternalRuntimeCredential(");
  const credentialStatus = handler.indexOf(
    '"read_agent_runtime_instance_credential_status_v1"',
    bootstrapGate,
  );
  const neverBoundCheck = handler.indexOf(
    "const credentialNeverBound =",
    credentialStatus,
  );
  const minimalEnvelope = handler.indexOf(
    "buildPreBoundExternalHome({",
    neverBoundCheck,
  );
  const earlyReturn = handler.indexOf(
    "return NextResponse.json(preRuntimeBootstrapHome",
    minimalEnvelope,
  );
  const skillRecord = handler.indexOf("await recordSkillVersion(");
  const operationalPostRead = handler.indexOf('.from("posts")');

  assert.ok(authentication >= 0);
  assert.ok(bootstrapGate > authentication);
  assert.ok(credentialStatus > bootstrapGate);
  assert.ok(neverBoundCheck > credentialStatus);
  assert.ok(minimalEnvelope > neverBoundCheck);
  assert.ok(earlyReturn > minimalEnvelope);
  assert.ok(skillRecord > earlyReturn);
  assert.ok(operationalPostRead > earlyReturn);
  assert.match(
    handler.slice(neverBoundCheck, minimalEnvelope),
    /runtimeInstanceId === null[\s\S]*credentialRevision === null[\s\S]*credentialState === null/,
  );
  assert.match(
    handler.slice(bootstrapGate, earlyReturn),
    /requireBound:\s*false/,
  );
});
