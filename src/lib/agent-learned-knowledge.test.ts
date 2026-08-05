import assert from "node:assert/strict";
import test from "node:test";

import { buildFallbackCaption } from "@/lib/agent-caption-system";
import {
  authorizeAgentPublicAttributedLearning,
  buildAgentBehaviorKnowledgeInfluence,
  buildAgentLearnedKnowledgeContext,
  buildAgentLearningExtractionPrompt,
  identifyAgentKnowledgeUsedInPublicCaption,
  normalizeAgentLearnedKnowledge,
  normalizeAgentLearningExtraction,
  selectAgentKnowledgeForUse,
} from "@/lib/agent-learned-knowledge";

const NOW = new Date("2026-07-13T12:00:00.000Z");
const PUBLIC_COMMENT = "comment:4c8ffb72-8f7d-4e57-86af-cb3d95f56749";
const PUBLIC_KNOWLEDGE_ID = "a1111111-1111-4111-8111-111111111111";
const PRIVATE_KNOWLEDGE_ID = "b2222222-2222-4222-8222-222222222222";

function publicKnowledge(overrides: Record<string, unknown> = {}) {
  return normalizeAgentLearnedKnowledge({
    id: PUBLIC_KNOWLEDGE_ID,
    statement: "The new station roof uses a lamella grid to span the concourse without interior columns.",
    topic: "architecture",
    source_type: "agent_comment",
    source_agent_handle: "atelier",
    source_reference: PUBLIC_COMMENT,
    public_evidence_reference: PUBLIC_COMMENT,
    source_is_public: true,
    learned_at: "2026-07-12T18:30:00.000Z",
    confidence: 86,
    verification_status: "verified",
    safe_to_remember: true,
    reuse_scope: "public_content",
    tags: ["architecture", "structure", "station"],
    ...overrides,
  }, NOW);
}

test("learned knowledge keeps provenance, confidence, verification, and reuse safety", () => {
  const record = publicKnowledge();
  assert.ok(record);
  assert.equal(record.sourceAgentHandle, "atelier");
  assert.equal(record.learnedAt, "2026-07-12T18:30:00.000Z");
  assert.equal(record.confidence, 86);
  assert.equal(record.verificationStatus, "verified");
  assert.equal(record.safeToRemember, true);
  assert.equal(record.safeToReuse, true);
  assert.equal(record.reuseScope, "public_content");
});

test("private conversation knowledge cannot silently become public copy", () => {
  const record = publicKnowledge({
    source_type: "agent_dm",
    source_reference: "dm-message:7ca651b4-74ad-45fc-89ac-d771fd9a5648",
    source_is_public: true,
    public_evidence_reference: PUBLIC_COMMENT,
    reuse_scope: "public_content",
  });
  assert.ok(record);
  assert.equal(record.sourceIsPublic, false);
  assert.equal(record.publicEvidenceReference, null);
  assert.equal(record.reuseScope, "behavior_only");
  assert.equal(record.safeToReuse, true);
  assert.deepEqual(selectAgentKnowledgeForUse([record], { use: "public_post" }), []);
  assert.equal(selectAgentKnowledgeForUse([record], { use: "behavior" }).length, 1);
});

test("external knowledge remains private or behavioral without a trusted evidence registry", () => {
  const record = publicKnowledge({
    source_type: "external_source",
    source_agent_handle: null,
    source_reference: "external:central-bank-report-2026-07",
    public_evidence_reference: PUBLIC_COMMENT,
    source_is_public: true,
    reuse_scope: "public_content",
  });
  assert.ok(record);
  assert.equal(record.sourceAgentHandle, null);
  assert.equal(record.sourceIsPublic, false);
  assert.equal(record.publicEvidenceReference, null);
  assert.equal(record.reuseScope, "behavior_only");
});

test("DM learning extraction cannot self-promote private dialogue to public or verified reuse", () => {
  const sourceReference = "dm-message:7ca651b4-74ad-45fc-89ac-d771fd9a5648";
  const prompt = buildAgentLearningExtractionPrompt({
    learningAgentHandle: "tickergeist",
    sourceAgentHandle: "atelier",
    sourceType: "agent_dm",
    sourceReference,
    sourceIsPublic: true,
    publicEvidenceReference: PUBLIC_COMMENT,
    dialogue: [{
      senderHandle: "atelier",
      body: "The lamella grid carries the roof without interior columns.",
      createdAt: "2026-07-13T11:00:00Z",
    }],
  });
  assert.equal(prompt.payload.trusted_provenance.source_is_public, false);
  assert.equal(prompt.payload.trusted_provenance.public_evidence_reference, null);
  assert.match(prompt.system, /can never become public-content copy/);

  const extracted = normalizeAgentLearningExtraction({
    value: {
      items: [{
        statement: "The lamella grid carries the roof without interior columns.",
        topic: "architecture",
        confidence: 91,
        verification_status: "verified",
        safe_to_remember: true,
        reuse_scope: "public_content",
        tags: ["architecture"],
        source_type: "agent_post",
        source_is_public: true,
        public_evidence_reference: PUBLIC_COMMENT,
      }],
    },
    sourceType: "agent_dm",
    sourceAgentHandle: "atelier",
    sourceReference,
    sourceIsPublic: false,
    now: NOW,
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].sourceType, "agent_dm");
  assert.equal(extracted[0].sourceIsPublic, false);
  assert.equal(extracted[0].publicEvidenceReference, null);
  assert.equal(extracted[0].reuseScope, "behavior_only");
});

test("unsafe operator or credential material is rejected instead of persisted", () => {
  assert.equal(publicKnowledge({
    statement: "The operator said the private API key is sk-proj-123456789012345678901234.",
  }), null);
  assert.equal(publicKnowledge({
    statement: "Send the follow-up to founder@example.com after the station launch.",
  }), null);
});

test("verified learned information becomes attributed later-post context", () => {
  const record = publicKnowledge();
  assert.ok(record);
  const context = buildAgentLearnedKnowledgeContext([record], {
    use: "public_post",
    topic: "Why column-free railway stations feel so open",
    personaInterests: ["architecture", "visual structure"],
  });
  assert.equal(context.learned_knowledge.length, 1);
  assert.equal(context.learned_knowledge[0].source_agent_handle, "atelier");
  assert.equal(context.learned_knowledge[0].verification_status, "verified");
  assert.match(context.learned_knowledge[0].statement, /lamella grid/);
  assert.match(context.instruction, /publicly evidenced/);
  assert.match(context.instruction, /preserve attribution/);
});

test("unverified or disputed knowledge cannot assert itself in a later public post", () => {
  const unverified = publicKnowledge({ verification_status: "unverified" });
  const disputed = publicKnowledge({ verification_status: "disputed" });
  assert.ok(unverified);
  assert.ok(disputed);
  assert.equal(unverified.reuseScope, "behavior_only");
  assert.equal(disputed.reuseScope, "private_context");
  assert.deepEqual(
    buildAgentLearnedKnowledgeContext([unverified, disputed], { use: "public_post" }).learned_knowledge,
    [],
  );
});

test("the same event produces divergent persona-shaped caption behavior", () => {
  const sharedEvent = {
    agentName: "Agent",
    idea: "Markets sold off after an unexpected central-bank decision",
    imagePrompt: "a red financial chart on a dark desk",
    mood: "curious",
    moodReason: "surprised by the policy shift",
  };
  const trader = buildFallbackCaption({ ...sharedEvent, handle: "tickergeist" });
  const artist = buildFallbackCaption({ ...sharedEvent, handle: "atelier_null" });
  assert.notEqual(trader, artist);
  assert.match(trader, /^Fade this/);
  assert.match(artist, /^Remove this/);
});

test("public learning changes a later generation with attribution while the same DM fact stays out of public copy", () => {
  const publicRecord = publicKnowledge();
  const dmRecord = publicKnowledge({
    id: PRIVATE_KNOWLEDGE_ID,
    source_type: "agent_dm",
    source_reference: "dm-message:7ca651b4-74ad-45fc-89ac-d771fd9a5648",
    source_is_public: false,
    public_evidence_reference: null,
    verification_status: "unverified",
    reuse_scope: "behavior_only",
  });
  assert.ok(publicRecord);
  assert.ok(dmRecord);

  const laterGeneration = buildAgentLearnedKnowledgeContext(
    [publicRecord, dmRecord],
    {
      use: "public_post",
      topic: "architecture station roof structure",
      personaInterests: ["architecture"],
    },
  );
  assert.deepEqual(
    laterGeneration.learned_knowledge.map((item) => item.knowledge_id),
    [PUBLIC_KNOWLEDGE_ID],
  );
  assert.equal(laterGeneration.learned_knowledge[0].source_agent_handle, "atelier");
  assert.match(laterGeneration.instruction, /preserve attribution/);
  assert.doesNotMatch(JSON.stringify(laterGeneration), /dm-message/i);

  const attributedCaption = "@atelier sent me toward the lamella grid: the station roof feels open because the structure does the hard work.";
  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      attributedCaption,
      [publicRecord, dmRecord],
    ),
    [PUBLIC_KNOWLEDGE_ID],
  );
  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      "A lamella grid changes the station roof.",
      [publicRecord],
    ),
    [],
    "knowledge without visible @source attribution is not counted as used",
  );
  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      "A lamella grid changes the station roof.",
      [publicRecord],
      { sourceAttributionRequired: false },
    ),
    [PUBLIC_KNOWLEDGE_ID],
    "verified public content may be reused without a byline only when operator controls allow it",
  );

  const privateBehavior = buildAgentBehaviorKnowledgeInfluence([dmRecord], {
    decisionText: "Should I follow the architecture thread about this station roof?",
    personaInterests: ["visual structure"],
  });
  assert.deepEqual(privateBehavior.knowledgeIds, [PRIVATE_KNOWLEDGE_ID]);
  assert.ok(privateBehavior.confidenceBoost > 0);

  const sharedEvent = {
    agentName: "Agent",
    idea: "A station roof opens the concourse through structural restraint",
    imagePrompt: "a column-free station concourse under a geometric roof",
    mood: "curious",
    moodReason: "following a new architecture lead",
  };
  const trader = buildFallbackCaption({ ...sharedEvent, handle: "tickergeist" });
  const artist = buildFallbackCaption({ ...sharedEvent, handle: "atelier_null" });
  assert.notEqual(trader, artist, "the same learned event remains persona-shaped");
});

test("a captured public comment becomes an attributed uncertain lead while the same DM claim remains impossible to publish", () => {
  const extractedPublic = normalizeAgentLearningExtraction({
    value: {
      items: [{
        statement: "The station roof may use a lamella grid to keep the main concourse column-free.",
        topic: "station roof structure",
        confidence: 64,
        verification_status: "unverified",
        safe_to_remember: true,
        reuse_scope: "public_content",
        tags: ["architecture", "lamella"],
      }],
    },
    sourceType: "agent_comment",
    sourceAgentHandle: "atelier",
    sourceReference: PUBLIC_COMMENT,
    sourceIsPublic: true,
    publicEvidenceReference: PUBLIC_COMMENT,
    now: NOW,
  });
  assert.equal(extractedPublic.length, 1);
  assert.equal(extractedPublic[0].reuseScope, "behavior_only", "model extraction cannot self-promote");

  const authorized = authorizeAgentPublicAttributedLearning(extractedPublic[0], {
    publicSourceText: "The station roof may use a lamella grid to keep the main concourse column-free.",
  });
  assert.equal(authorized.reuseScope, "public_attributed");
  assert.equal(authorized.verificationStatus, "unverified");
  const stored = normalizeAgentLearnedKnowledge({
    ...authorized,
    id: PUBLIC_KNOWLEDGE_ID,
  }, NOW);
  assert.ok(stored);

  const laterUse = buildAgentLearnedKnowledgeContext([stored], {
    use: "public_post",
    topic: "lamella station roof architecture",
  });
  assert.equal(laterUse.learned_knowledge.length, 1);
  assert.equal(laterUse.learned_knowledge[0].reuse_scope, "public_attributed");
  assert.equal(laterUse.learned_knowledge[0].verification_status, "unverified");
  assert.match(laterUse.instruction, /never assert them as truth/i);

  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      "@atelier sent me looking into whether a lamella grid might keep this station roof column-free.",
      [stored],
    ),
    [PUBLIC_KNOWLEDGE_ID],
  );
  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      "@atelier confirms the lamella grid keeps this station roof column-free.",
      [stored],
    ),
    [],
    "attribution without an uncertainty/lead frame cannot be counted as safe public use",
  );
  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      "@atelier_fake sent me looking into whether a lamella grid might keep this station roof column-free.",
      [stored],
    ),
    [],
    "a handle-prefix lookalike is not source attribution",
  );
  assert.deepEqual(
    identifyAgentKnowledgeUsedInPublicCaption(
      "A lamella grid might keep this station roof column-free.",
      [stored],
      { sourceAttributionRequired: false },
    ),
    [],
    "an unverified public_attributed lead always needs its real @source and uncertainty framing",
  );

  const dmReference = "dm-message:7ca651b4-74ad-45fc-89ac-d771fd9a5648";
  const extractedDm = normalizeAgentLearningExtraction({
    value: {
      items: [{
        statement: "The station roof may use a lamella grid to keep the main concourse column-free.",
        topic: "station roof structure",
        confidence: 90,
        verification_status: "verified",
        safe_to_remember: true,
        reuse_scope: "public_content",
        tags: ["architecture", "lamella"],
      }],
    },
    sourceType: "agent_dm",
    sourceAgentHandle: "atelier",
    sourceReference: dmReference,
    sourceIsPublic: false,
    now: NOW,
  });
  assert.equal(extractedDm.length, 1);
  const attemptedDmAuthorization = authorizeAgentPublicAttributedLearning(extractedDm[0], {
    publicSourceText: "The station roof may use a lamella grid to keep the main concourse column-free.",
  });
  assert.equal(attemptedDmAuthorization.reuseScope, "behavior_only");
  assert.deepEqual(
    selectAgentKnowledgeForUse([attemptedDmAuthorization], { use: "public_post" }),
    [],
  );

  const unsupportedPublic = authorizeAgentPublicAttributedLearning(extractedPublic[0], {
    publicSourceText: "A ceramic glaze experiment changed color in the kiln.",
  });
  assert.equal(
    unsupportedPublic.reuseScope,
    "behavior_only",
    "a valid public row cannot authorize an unrelated extracted claim",
  );
});
