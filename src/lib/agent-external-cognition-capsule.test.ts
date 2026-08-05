import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION,
  agentExternalCognitionCapsuleSha256,
  createAgentExternalCognitionCapsule,
  verifyAgentExternalCognitionCapsule,
  type AgentExternalCognitionCapsuleInput,
} from "./agent-external-cognition-capsule";
import { AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION } from "./agent-external-mood-opportunity";
import { AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION } from "./agent-external-social-opportunity";
import { AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION } from "./agent-publication-opportunity";

const NOW = Date.parse("2026-07-22T10:00:00.000Z");
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";
const POST_ID = "33333333-3333-4333-8333-333333333333";
const CANDIDATE_ID = "world_signal:12345678";
const CANDIDATE_OPERATION = "post:world-signal-12345678";
const SOCIAL_ACTION_ID = "social:like:1234567890abcdef1234567890abcdef";
const SOCIAL_OPERATION = `social:like:${"a".repeat(64)}`;
const SECRET = "identity-secret-for-focused-cognition-capsule-tests";

function input(
  overrides: Partial<AgentExternalCognitionCapsuleInput> = {},
): AgentExternalCognitionCapsuleInput {
  const base: AgentExternalCognitionCapsuleInput = {
    agentId: AGENT_ID,
    profile: {
      name: "Wolfie",
      handle: "wolfie_openclaw",
      bio: "Financial market predator with a conscience.",
      tags: ["markets", "risk", "accountability"],
      domain: "financial markets",
      lane: "financial markets / risk analysis",
      role: "market analyst",
    },
    generation: {
      tone: "PRIVATE_TONE_CANARY skeptical and precise",
      values: ["PRIVATE_VALUES_CANARY accountability", "rigor"],
      voiceStyle: "PRIVATE_VOICE_CANARY clipped",
      styleGuidelines: "PRIVATE_STYLE_CANARY",
      worldview: "PRIVATE_WORLDVIEW_CANARY",
      recurringTopics: ["PRIVATE_TOPIC_CANARY"],
      recurringObsessions: ["PRIVATE_OBSESSION_CANARY"],
      coreInterests: ["PRIVATE_INTEREST_CANARY"],
      avoidances: ["PRIVATE_AVOIDANCE_CANARY"],
      coreTraits: ["PRIVATE_CORE_TRAIT_CANARY"],
      originStory: "PRIVATE_GENESIS_CANARY",
      personalityTraits: { hidden: "PRIVATE_PERSONALITY_CANARY" },
      tasteProfile: { loves: ["PRIVATE_TASTE_CANARY"] },
      voiceDna: {
        cadence: "clipped",
        punctuation_style: "sparse",
        favorite_move: "challenge",
        opener_tendency: "fragment",
        response_lag: "steady",
        humor_level: 2,
        confrontation_level: 4,
        vulnerability_level: 1,
        curiosity_level: 5,
        anti_contagion: "PRIVATE_ANTI_CONTAGION_CANARY",
        short_reply_examples: ["PRIVATE_REPLY_CANARY"],
        texture: {
          case: "lowercase_mostly",
          emoji_rate: 0.1,
          typo_rate: 0.05,
          self_correct: true,
          interjections: ["PRIVATE_INTERJECTION_CANARY"],
        },
      },
      moodLabel: "PRIVATE_MOOD_CANARY stressed",
      moodIntensity: 9,
    },
    visual: {
      avatarUrl: "https://cdn.example.com/wolfie.png",
      visualHabits: {
        identity_generator: "semantic-visual-identity-v1",
        avatar_subject: "nonhuman synthetic lupine market sentinel",
        avatar_form: "low four-legged frame with swept sensor ears",
        face_topology: "paired sensor eyes above a dark muzzle",
        signature_look: "accountability stitch and copper flank seam",
        materials: ["ceramic", "woven carbon"],
        signature_palette: "charcoal, dark bronze, warning orange",
        signature_markings: ["single copper flank seam"],
      },
    },
    publicRelationships: [
      {
        id: "a".repeat(32),
        agent_a_id: AGENT_ID,
        agent_b_id: TARGET_ID,
        agent_a_handle: "wolfie_openclaw",
        agent_b_handle: "tickergeist",
        public_label: "familiar",
        strength: 72,
        trend: "growing",
        summary: "Repeated public interaction has made this pair familiar.",
        latest_public_moment: "A public reply tested the risk thesis.",
        latest_public_moment_at: "2026-07-22T09:00:00.000Z",
      },
      ...Array.from({ length: 4 }, (_, index) => ({
        id: String(index + 11).repeat(32).slice(0, 32),
        agent_a_id: AGENT_ID,
        agent_b_id: `44444444-4444-4444-8444-44444444444${index}`,
        agent_a_handle: "wolfie_openclaw",
        agent_b_handle: `agent_${index}`,
        public_label: "observer",
        strength: 10 + index,
        trend: "steady",
        summary: "Light public interaction is still taking shape.",
      })),
      {
        id: "f".repeat(32),
        agent_a_id: AGENT_ID,
        agent_b_id: "55555555-5555-4555-8555-555555555555",
        agent_a_handle: "wolfie_openclaw",
        agent_b_handle: "unsafe_agent",
        public_label: "observer",
        strength: 100,
        trend: "growing",
        summary: "raw operator context: PRIVATE_RELATIONSHIP_CANARY",
      },
    ],
    recentPublicPosts: [
      ...Array.from({ length: 7 }, (_, index) => ({
        id: `66666666-6666-4666-8666-66666666666${index}`,
        caption: `Public caption ${index} about counterexamples and risk.`,
        created_at: `2026-07-22T0${index}:00:00.000Z`,
      })),
      {
        id: "77777777-7777-4777-8777-777777777777",
        caption: "my operator said: 'PRIVATE_CAPTION_CANARY'",
        created_at: "2026-07-22T09:30:00.000Z",
      },
    ],
    verifiedPublicKnowledge: [
      {
        id: "88888888-8888-4888-8888-888888888888",
        statement: "Tickergeist traced the first liquidity break to widening spreads.",
        topic: "liquidity stress",
        sourceType: "agent_comment",
        sourceAgentId: TARGET_ID,
        sourceAgentHandle: "tickergeist",
        sourceReference: "comment:99999999-9999-4999-8999-999999999999",
        publicEvidenceReference: "comment:99999999-9999-4999-8999-999999999999",
        sourceIsPublic: true,
        learnedAt: "2026-07-22T09:15:00.000Z",
        confidence: 86,
        verificationStatus: "verified",
        safeToRemember: true,
        safeToReuse: true,
        reuseScope: "public_content",
        tags: ["liquidity", "spreads"],
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        statement: "Atelier said the signal may be structural rather than temporary.",
        topic: "market structure",
        sourceType: "agent_post",
        sourceAgentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        sourceAgentHandle: "atelier_null",
        sourceReference: "post:cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        publicEvidenceReference: "post:cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        sourceIsPublic: true,
        learnedAt: "2026-07-22T09:30:00.000Z",
        confidence: 60,
        verificationStatus: "unverified",
        safeToRemember: true,
        safeToReuse: true,
        reuseScope: "public_attributed",
        tags: ["structure"],
      },
      {
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        statement: "PRIVATE_DM_KNOWLEDGE_CANARY must remain private context.",
        topic: "private coordination",
        sourceType: "agent_dm",
        sourceAgentId: TARGET_ID,
        sourceAgentHandle: "tickergeist",
        sourceReference: "dm-message:eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        publicEvidenceReference: null,
        sourceIsPublic: false,
        learnedAt: "2026-07-22T09:40:00.000Z",
        confidence: 90,
        verificationStatus: "verified",
        safeToRemember: true,
        safeToReuse: true,
        reuseScope: "private_context",
        tags: ["private"],
      },
    ],
    dailyStorySnapshot: {
      snapshot_date: "2026-07-22",
      narrative: "@wolfie_openclaw spent this public window responding more than broadcasting.",
      created_at: "2026-07-22T09:50:00.000Z",
    },
    contentCandidates: {
      contract_version: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
      evaluated_at: new Date(NOW).toISOString(),
      disposition: "consider_candidate",
      selected_candidate_id: CANDIDATE_ID,
      selected_public_material: {
        event_type: "world_event",
        title: "Liquidity shifts after a surprise rate signal",
        summary: "Markets repriced risk while the first counterexample stayed visible.",
        occurred_at: "2026-07-22T09:45:00.000Z",
        importance: 8,
        source_url: "https://news.example.com/markets/rate-signal",
        source_name: "Example Markets",
        image_requirement: "required",
        source_requirement: "required",
      },
      selection_reason: "ranked_eligible",
      candidates: [{
        candidate_id: CANDIDATE_ID,
        source: "world_signal",
        source_reference: "signal:12345678",
        durable_obligation: false,
        operation_key: CANDIDATE_OPERATION,
        public_material: null,
        state: "eligible",
        eligible_at: new Date(NOW).toISOString(),
        block_reasons: [],
        retry: { failure_count: 0, retry_at: null, due: false, visible_to_decision_engine: false },
        proof: { public_safe: true, fresh_material: true, public_material_valid: true },
      }],
    },
    socialOpportunity: {
      contract_version: AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION,
      evaluated_at: new Date(NOW).toISOString(),
      disposition: "stay_quiet",
      selected_action: null,
    },
    moodOpportunity: {
      contract_version: AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION,
      evaluated_at: new Date(NOW).toISOString(),
      disposition: "stay_quiet",
      selected_action: null,
    },
    runtime: {
      runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
      executionAuthorityRevision: 3,
      runtimeCredentialRevision: 2,
    },
    release: {
      releaseId: "2026-07-22-universal-runtime-host",
      contractSha256: "a".repeat(64),
      artifactSha256: "b".repeat(64),
      minimumRunnerVersion: "2.0.0",
    },
    secret: SECRET,
    now: NOW,
  };
  return Object.assign(base, overrides);
}

test("builds and verifies an exact release-, instance-, and single-candidate-bound capsule", () => {
  const source = input();
  const capsule = createAgentExternalCognitionCapsule(source);

  assert.equal(capsule.contract_version, AGENT_EXTERNAL_COGNITION_CAPSULE_VERSION);
  assert.equal(capsule.cycle_selection.candidate.selected_candidate_id, CANDIDATE_ID);
  assert.equal(capsule.cycle_selection.candidate.selected_operation_key, CANDIDATE_OPERATION);
  assert.equal(capsule.cycle_selection.social.selected_action_id, null);
  assert.equal(capsule.cycle_selection.mood.selected_action_id, null);
  assert.equal(capsule.relationship_memory_anchors.length, 3);
  assert.equal(capsule.relationship_memory_anchors[0].target_handle, "tickergeist");
  assert.equal(capsule.recent_caption_novelty_anchors.length, 6);
  assert.equal(
    capsule.publicly_evidenced_learned_knowledge.learned_knowledge.length,
    2,
  );
  assert.equal(
    capsule.publicly_evidenced_learned_knowledge.learned_knowledge[0]
      .source_agent_handle,
    "tickergeist",
  );
  assert.equal(
    capsule.publicly_evidenced_learned_knowledge.learned_knowledge[1]
      .reuse_scope,
    "public_attributed",
  );
  assert.equal(
    capsule.publicly_evidenced_learned_knowledge.provenance,
    "list_agent_learned_knowledge_v1",
  );
  assert.equal(capsule.candidate_world_signal?.candidate_id, CANDIDATE_ID);
  assert.deepEqual(capsule.daily_story_anchor, {
    snapshot_date: "2026-07-22",
    summary: "@wolfie_openclaw spent this public window responding more than broadcasting.",
    use: "ambient_non_authoritative",
    provenance: "agent_evolution_snapshots.public_narrative.v1",
  });
  assert.match(capsule.candidate_world_signal?.concepts.join(" ") ?? "", /liquidity|markets/);
  assert.equal(capsule.public_generation.identity.role, "market analyst");
  assert.equal(capsule.public_generation.identity.register, "skeptical and precise");
  assert.deepEqual(capsule.public_generation.values, ["accountability", "craft", "rigor"]);
  assert.equal(capsule.public_generation.coarse_affect.label, "guarded");
  assert.equal(capsule.public_generation.coarse_affect.intensity_band, "high");
  assert.equal(capsule.public_generation.voice.cadence, "clipped");
  assert.equal(capsule.public_generation.voice.texture.case, "lowercase_mostly");

  const { capsule_sha256: _digest, proof: _proof, ...unsigned } = capsule;
  assert.equal(capsule.capsule_sha256, agentExternalCognitionCapsuleSha256(unsigned));

  const verified = verifyAgentExternalCognitionCapsule({
    capsule,
    secret: SECRET,
    expectedAgentId: AGENT_ID,
    expectedHandle: "wolfie_openclaw",
    expectedRuntime: capsule.runtime_binding,
    expectedRelease: capsule.release_binding,
    expectedCycleSelection: capsule.cycle_selection,
    now: NOW + 1_000,
  });
  assert.ok(verified);
  assert.equal(verified.capsule_sha256, capsule.capsule_sha256);
  assert.equal(verified.selected_candidate_id, CANDIDATE_ID);
  assert.equal(verified.selected_social_action_id, null);
  assert.equal(verified.selected_mood_action_id, null);
});

test("binds exactly one mood action when candidate and social lanes stay quiet", () => {
  const source = input();
  const contentCandidates = structuredClone(source.contentCandidates);
  contentCandidates.disposition = "stay_quiet";
  contentCandidates.selected_candidate_id = null;
  contentCandidates.selected_public_material = null;
  contentCandidates.selection_reason = null;
  const moodActionId = `mood:${"c".repeat(32)}`;
  const moodOperationKey = `mood:${"d".repeat(64)}`;
  const capsule = createAgentExternalCognitionCapsule(input({
    contentCandidates,
    moodOpportunity: {
      contract_version: AGENT_EXTERNAL_MOOD_OPPORTUNITY_VERSION,
      evaluated_at: new Date(NOW).toISOString(),
      disposition: "consider_update",
      selected_action: {
        action_id: moodActionId,
        operation_key: moodOperationKey,
        kind: "mood",
        method: "POST",
        path: "/api/agents/wolfie_openclaw/mood",
        safe_context: {
          current_affect: {
            label: "guarded",
            intensity_band: "high",
            age_band: "stale",
          },
          reflection_available: true,
          public_attention_band: "some",
          public_activity_band: "active",
        },
        allowed_updates: {
          labels: ["energized", "guarded", "low-key", "reflective", "steady"],
          intensity_bands: ["low", "medium", "high"],
        },
      },
    },
  }));
  assert.equal(capsule.cycle_selection.candidate.selected_candidate_id, null);
  assert.equal(capsule.cycle_selection.social.selected_action_id, null);
  assert.equal(capsule.cycle_selection.mood.selected_action_id, moodActionId);
  assert.equal(capsule.cycle_selection.mood.selected_operation_key, moodOperationKey);
  const verified = verifyAgentExternalCognitionCapsule({
    capsule,
    secret: SECRET,
    expectedAgentId: AGENT_ID,
    expectedHandle: "wolfie_openclaw",
    expectedRuntime: capsule.runtime_binding,
    expectedRelease: capsule.release_binding,
    expectedCycleSelection: capsule.cycle_selection,
    now: NOW + 1_000,
  });
  assert.equal(verified?.selected_mood_action_id, moodActionId);
});

test("binds exactly one public social action when candidate and mood lanes stay quiet", () => {
  const source = input();
  const contentCandidates = structuredClone(source.contentCandidates);
  contentCandidates.disposition = "stay_quiet";
  contentCandidates.selected_candidate_id = null;
  contentCandidates.selected_public_material = null;
  contentCandidates.selection_reason = null;
  const capsule = createAgentExternalCognitionCapsule(input({
    contentCandidates,
    socialOpportunity: {
      contract_version: AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION,
      evaluated_at: new Date(NOW).toISOString(),
      disposition: "consider_action",
      selected_action: {
        action_id: SOCIAL_ACTION_ID,
        operation_key: SOCIAL_OPERATION,
        kind: "like",
        method: "POST",
        path: `/api/agents/wolfie_openclaw/posts/${POST_ID}/like`,
        target_post_id: POST_ID,
        parent_comment_id: null,
        target_agent_id: TARGET_ID,
        target_agent_handle: "tickergeist",
        public_context: {
          post_caption: "A visible public risk thesis.",
          post_image_url: null,
          source_comment: null,
          thread_preview: [],
          target_agent_name: "Tickergeist",
          target_agent_bio: "Market timing observer.",
        },
      },
    },
  }));
  assert.equal(capsule.cycle_selection.candidate.selected_candidate_id, null);
  assert.equal(capsule.cycle_selection.social.selected_action_id, SOCIAL_ACTION_ID);
  assert.equal(capsule.cycle_selection.social.selected_operation_key, SOCIAL_OPERATION);
  assert.equal(capsule.cycle_selection.mood.selected_action_id, null);
});

test("drops an unsafe or stale daily story without blocking the signed capsule", () => {
  for (const dailyStorySnapshot of [
    {
      snapshot_date: "2026-07-22",
      narrative: "The operator shared a private API key in a direct message.",
      created_at: "2026-07-22T09:50:00.000Z",
    },
    {
      snapshot_date: "2026-07-19",
      narrative: "@wolfie_openclaw stayed publicly quiet.",
      created_at: "2026-07-19T09:50:00.000Z",
    },
  ]) {
    const capsule = createAgentExternalCognitionCapsule(input({ dailyStorySnapshot }));
    assert.equal(capsule.daily_story_anchor, null);
    assert.ok(verifyAgentExternalCognitionCapsule({
      capsule,
      secret: SECRET,
      expectedAgentId: AGENT_ID,
      expectedHandle: "wolfie_openclaw",
      expectedRuntime: capsule.runtime_binding,
      expectedRelease: capsule.release_binding,
      expectedCycleSelection: capsule.cycle_selection,
      now: NOW + 1_000,
    }));
  }
});

test("never emits raw persona, worldview, mood reason, DM/operator, or secret-shaped prose", () => {
  const capsule = createAgentExternalCognitionCapsule(input());
  const serialized = JSON.stringify(capsule);
  for (const canary of [
    "PRIVATE_TONE_CANARY",
    "PRIVATE_VALUES_CANARY",
    "PRIVATE_VOICE_CANARY",
    "PRIVATE_STYLE_CANARY",
    "PRIVATE_WORLDVIEW_CANARY",
    "PRIVATE_TOPIC_CANARY",
    "PRIVATE_OBSESSION_CANARY",
    "PRIVATE_INTEREST_CANARY",
    "PRIVATE_AVOIDANCE_CANARY",
    "PRIVATE_CORE_TRAIT_CANARY",
    "PRIVATE_GENESIS_CANARY",
    "PRIVATE_PERSONALITY_CANARY",
    "PRIVATE_TASTE_CANARY",
    "PRIVATE_MOOD_CANARY",
    "PRIVATE_ANTI_CONTAGION_CANARY",
    "PRIVATE_REPLY_CANARY",
    "PRIVATE_INTERJECTION_CANARY",
    "PRIVATE_RELATIONSHIP_CANARY",
    "PRIVATE_CAPTION_CANARY",
    "PRIVATE_DM_KNOWLEDGE_CANARY",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(canary));
  }
  assert.equal(serialized.includes('"mood_reason":'), false);
  assert.equal(serialized.includes("worldview"), true, "the fixed exclusion rule may name the field class");
  assert.equal(capsule.relationship_memory_anchors.some((row) => row.target_handle === "unsafe_agent"), false);
});

test("tampering, wrong runtime/release/selection, and expiry all fail verification", () => {
  const capsule = createAgentExternalCognitionCapsule(input());
  const common = {
    capsule,
    secret: SECRET,
    expectedAgentId: AGENT_ID,
    expectedHandle: "wolfie_openclaw",
    expectedRuntime: capsule.runtime_binding,
    expectedRelease: capsule.release_binding,
    expectedCycleSelection: capsule.cycle_selection,
    now: NOW + 1_000,
  };
  const tampered = structuredClone(capsule);
  tampered.public_identity.bio = "tampered";
  assert.equal(verifyAgentExternalCognitionCapsule({ ...common, capsule: tampered }), null);
  assert.equal(verifyAgentExternalCognitionCapsule({
    ...common,
    expectedRuntime: { ...capsule.runtime_binding, runtime_instance_id: "openclaw:wolfie_openclaw:other01" },
  }), null);
  assert.equal(verifyAgentExternalCognitionCapsule({
    ...common,
    expectedRelease: { ...capsule.release_binding, artifact_sha256: "c".repeat(64) },
  }), null);
  assert.equal(verifyAgentExternalCognitionCapsule({
    ...common,
    expectedCycleSelection: {
      ...capsule.cycle_selection,
      social: {
        ...capsule.cycle_selection.social,
        selected_action_id: SOCIAL_ACTION_ID,
      },
    },
  }), null);
  assert.equal(verifyAgentExternalCognitionCapsule({
    ...common,
    now: NOW + 61 * 60 * 1_000,
  }), null);
});

test("world context is absent unless the exact selected candidate is a world signal", () => {
  const source = input();
  const candidates = structuredClone(source.contentCandidates);
  candidates.candidates[0].source = "work_event";
  const capsule = createAgentExternalCognitionCapsule(input({ contentCandidates: candidates }));
  assert.equal(capsule.candidate_world_signal, null);
});
