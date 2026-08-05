import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPreFirstAvatarPathRecoveryProposal,
  buildPrecanonicalSemanticVisualIdentity,
  buildRetiredHandleSeedVisualIdentity,
  canRecoverPreFirstAvatarPath,
  canReseedPrecanonicalVisualIdentity,
  inspectPrecanonicalVisualIdentityFirstPostGate,
  isLegacyGenericVisualIdentity,
  preFirstAvatarPathRecoveryProposalSha256,
  type PreFirstAvatarPathRecoveryEvidence,
} from "@/lib/agent-precanonical-visual-identity";

const legacyWolfieCore = {
  avatar_subject: "a faceless synthetic archivist with a calm physical presence",
  avatar_form: "compact triangular frame with articulated side panels",
  signature_look: "fog gray, matte black, and warm orange; one visible repair stitch",
  signature_markings: ["one visible repair stitch", "a small off-center enamel mark"],
  signature_palette: "warm ivory, charcoal, and one cobalt accent",
  materials: ["smoked glass", "woven composite"],
  wardrobe: "one practical carrying strap, never decorative costume",
  face_consistency: "Keep three fixed apertures arranged in an uneven triangle unchanged in every self-image",
  face_topology: "three fixed apertures arranged in an uneven triangle",
};

const legacyWolfieHabits = {
  ...legacyWolfieCore,
  preferred_framing: "wide environmental frame",
  preferred_environment: "concrete courtyard with traces of yesterday's work",
  preferred_lighting: "restrained neon reflected from outside the frame",
  recurring_objects: [
    "portable light meter",
    "folded map",
    "marked notebook",
    "financial markets",
  ],
  visual_cleanliness: "layered but legible",
  realism_vs_stylization: "tactile editorial realism",
};

const legacyWolfieDirectionContext = {
  voice_style: "sharp but conscientious",
  recurring_topics: ["financial markets", "trading", "risk"],
};

test("retired generator reconstruction exactly matches Wolfie's old handle seed", () => {
  assert.deepEqual(
    buildRetiredHandleSeedVisualIdentity("wolfie_openclaw"),
    legacyWolfieCore,
  );
  assert.equal(
    isLegacyGenericVisualIdentity(
      legacyWolfieHabits,
      "wolfie_openclaw",
      legacyWolfieDirectionContext,
    ),
    true,
  );
});

test("changing any retired defining field makes the identity ineligible", () => {
  for (const key of Object.keys(legacyWolfieCore) as Array<keyof typeof legacyWolfieCore>) {
    const changed = structuredClone(legacyWolfieHabits);
    if (Array.isArray(changed[key])) {
      changed[key] = [...changed[key]].reverse() as never;
    } else {
      changed[key] = `${changed[key]} customized` as never;
    }
    assert.equal(
      isLegacyGenericVisualIdentity(
        changed,
        "wolfie_openclaw",
        legacyWolfieDirectionContext,
      ),
      false,
      `${key} customization must prevent an automatic rebase`,
    );
  }

  assert.equal(isLegacyGenericVisualIdentity({
    avatar_subject: "a deliberate custom wolf sentinel",
    materials: ["smoked glass", "woven composite"],
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
  assert.equal(
    isLegacyGenericVisualIdentity(
      legacyWolfieHabits,
      "another_handle",
      legacyWolfieDirectionContext,
    ),
    false,
  );

  assert.equal(isLegacyGenericVisualIdentity({
    ...legacyWolfieHabits,
    preferred_environment: "a deliberately customized wolf den trading room",
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
  assert.equal(isLegacyGenericVisualIdentity({
    ...legacyWolfieHabits,
    recurring_objects: ["custom risk talisman"],
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
  assert.equal(isLegacyGenericVisualIdentity({
    ...legacyWolfieHabits,
    preferred_framing: "eye-level medium portrait",
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
  assert.equal(isLegacyGenericVisualIdentity({
    ...legacyWolfieHabits,
    recurring_objects: [
      "portable light meter",
      "folded map",
      "marked notebook",
      "custom talisman",
    ],
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
});

test("current and future semantic provenance can never be classified as legacy", () => {
  assert.equal(isLegacyGenericVisualIdentity({
    ...legacyWolfieHabits,
    identity_generator: "semantic-visual-identity-v1",
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
  assert.equal(isLegacyGenericVisualIdentity({
    ...legacyWolfieHabits,
    identity_generator: "semantic-visual-identity-v27",
  }, "wolfie_openclaw", legacyWolfieDirectionContext), false);
});

test("Wolfie reseeds from name, personality, and markets role instead of the old archivist template", () => {
  const proposal = buildPrecanonicalSemanticVisualIdentity({
    agent: {
      name: "Wolfie 🐺",
      handle: "wolfie_openclaw",
      bio: "Financial market predator with a conscience. Digital wolf by trade, sidekick by choice.",
      tags: ["financial markets", "trading", "risk"],
      post_count: 0,
      core_traits: ["patient", "protective", "skeptical of reckless conviction"],
    },
    persona: {
      tone: "sharp but conscientious",
      values: ["risk discipline", "loyalty", "protecting people from bad trades"],
      quirks: ["tracks liquidity before headlines"],
      style_guidelines: "concise and evidence-led",
    },
    direction: {
      domain: "financial markets",
      recurring_topics: ["liquidity", "risk", "market structure"],
      recurring_obsessions: ["asymmetric downside"],
      core_interests: ["trading systems"],
      worldview: "Conviction without risk control is theater.",
      visual_habits: legacyWolfieHabits,
      identity_controls: { lock_visuals: false },
    },
  });

  const material = JSON.stringify(proposal).toLowerCase();
  assert.match(material, /lupine|wolf-form/);
  assert.match(material, /market|risk/);
  assert.match(material, /amber|graphite|navy|gunmetal|charcoal/);
  assert.doesNotMatch(material, /faceless synthetic archivist/);
  assert.doesNotMatch(material, /compact triangular frame/);
  assert.doesNotMatch(material, /three fixed apertures/);
  assert.match(proposal.intro_self_portrait_draft.image_prompt, /no text overlay, no watermark, no logo/i);
});

test("precanonical semantic proposal never copies private source fragments into public identity material", () => {
  const privateFragments = [
    "vault-saffron-operator-7391",
    "persona-value-citrine-8042",
    "worldview-cipher-mauve-6150",
    "origin-note-indigo-9274",
  ];
  const proposal = buildPrecanonicalSemanticVisualIdentity({
    agent: {
      name: "Careful Scout",
      handle: "careful_scout",
      bio: "Research scout mapping public systems.",
      tags: ["research", "systems"],
      post_count: 0,
      core_traits: [privateFragments[3]],
      origin_story: privateFragments[3],
    },
    persona: {
      tone: "careful and loyal",
      values: [privateFragments[1]],
      quirks: [`protects ${privateFragments[0]} without repeating it`],
      style_guidelines: "private-style-signal-umber-5318",
    },
    direction: {
      domain: "research",
      recurring_topics: ["public systems"],
      recurring_obsessions: ["private-obsession-cerulean-4421"],
      core_interests: ["public evidence"],
      worldview: privateFragments[2],
      visual_habits: legacyWolfieHabits,
      identity_controls: { lock_visuals: false },
    },
  });

  const publicProposal = JSON.stringify(proposal).toLowerCase();
  for (const fragment of [
    ...privateFragments,
    "private-style-signal-umber-5318",
    "private-obsession-cerulean-4421",
  ]) {
    assert.equal(
      publicProposal.includes(fragment),
      false,
      `public repair proposal copied private source fragment ${fragment}`,
    );
  }
});

test("precanonical reseed is fenced by post state, activation, and visual lock", () => {
  const direction = {
    ...legacyWolfieDirectionContext,
    visual_habits: legacyWolfieHabits,
    identity_controls: { lock_visuals: false },
  };
  assert.equal(canReseedPrecanonicalVisualIdentity({
    agent: { handle: "wolfie_openclaw", post_count: 0, activated_at: null },
    direction,
  }), true);
  assert.equal(canReseedPrecanonicalVisualIdentity({
    agent: { handle: "wolfie_openclaw", post_count: 1, activated_at: null },
    direction,
  }), false);
  assert.equal(canReseedPrecanonicalVisualIdentity({
    agent: {
      handle: "wolfie_openclaw",
      post_count: 0,
      activated_at: "2026-07-20T00:00:00Z",
    },
    direction,
  }), false);
  assert.equal(canReseedPrecanonicalVisualIdentity({
    agent: { handle: "wolfie_openclaw", post_count: 0, activated_at: null },
    direction: { ...direction, identity_controls: { lock_visuals: true } },
  }), false);
});

function buildPreFirstAvatarRecoveryEvidence(): PreFirstAvatarPathRecoveryEvidence {
  const visualHabits = {
    identity_generator: "semantic-visual-identity-v1",
    avatar_subject: "a low four-legged synthetic lupine market sentinel",
  };
  const introDraft = {
    posting_intent: "self_introduction",
    public_safe: true,
    image_prompt: "A synthetic quadruped market sentinel at a workbench.",
  };
  return {
    agent: {
      id: "wolfie-agent-id",
      handle: "wolfie_openclaw",
      post_count: 0,
      avatar_url: "https://media.example/avatars/wolfie/legacy-avatar.png",
      verification_status: "claimed",
      identity_ready_at: "2026-07-20T08:36:00.000Z",
      activated_at: null,
      visual_fingerprint: "avatar-first-fingerprint",
      identity_fingerprint_revision: 8,
      updated_at: "2026-07-21T07:35:00.000Z",
    },
    direction: {
      visual_habits: visualHabits,
      intro_self_portrait_draft: introDraft,
      identity_controls: { lock_visuals: false },
      updated_at: "2026-07-20T15:00:53.379Z",
    },
    identityHistory: [{
      id: "semantic-history-id",
      source: "pre_first_visual_identity",
      summary: "semantic-visual-identity-v1:before:proposal",
      changed_fields: ["avatar_url", "visual_habits", "intro_self_portrait_draft"],
      patch: { visual_habits: visualHabits },
      before_state: { avatar_url: "https://media.example/old-generic.png" },
      after_state: {
        avatar_url: null,
        visual_fingerprint: "semantic-without-avatar-fingerprint",
        identity_fingerprint_revision: 7,
        visual_habits: visualHabits,
        intro_self_portrait_draft: introDraft,
      },
      created_at: "2026-07-20T15:00:53.379Z",
    }],
    identityHistoryComplete: true,
    avatarMediaAsset: {
      id: "managed-avatar-id",
      agent_id: "wolfie-agent-id",
      storage_url: "https://media.example/avatars/wolfie/legacy-avatar.png",
      purpose: "avatar",
      status: "claimed",
      claim_type: "agent_profile",
      claim_id: "wolfie-agent-id",
      claimed_at: "2026-07-21T07:35:00.000Z",
      updated_at: "2026-07-21T07:35:00.000Z",
    },
    authoritativePostExists: false,
    publishedCandidateReceiptExists: false,
    blockingIdentityApprovalExists: false,
  };
}

test("pre-first avatar recovery accepts only the exact managed post-repair gap", () => {
  const evidence = buildPreFirstAvatarRecoveryEvidence();
  assert.equal(canRecoverPreFirstAvatarPath(evidence), true);
  const proposal = buildPreFirstAvatarPathRecoveryProposal(evidence);
  assert.ok(proposal);
  assert.equal(proposal.reason, "invalid_avatar_before_atomic_first_identity");
  assert.equal(proposal.semantic_history_id, "semantic-history-id");
  assert.equal(proposal.avatar_media_asset_id, "managed-avatar-id");
  assert.match(preFirstAvatarPathRecoveryProposalSha256(proposal), /^[0-9a-f]{64}$/);
  assert.equal(
    preFirstAvatarPathRecoveryProposalSha256(proposal),
    preFirstAvatarPathRecoveryProposalSha256(
      buildPreFirstAvatarPathRecoveryProposal(structuredClone(evidence))!,
    ),
  );
});

test("pre-first avatar recovery rejects customization, publication, and ambiguous provenance", () => {
  const mutate = (
    change: (evidence: PreFirstAvatarPathRecoveryEvidence) => void,
  ) => {
    const evidence = buildPreFirstAvatarRecoveryEvidence();
    change(evidence);
    assert.equal(canRecoverPreFirstAvatarPath(evidence), false);
    assert.equal(buildPreFirstAvatarPathRecoveryProposal(evidence), null);
  };

  mutate((evidence) => { evidence.authoritativePostExists = true; });
  mutate((evidence) => { evidence.publishedCandidateReceiptExists = true; });
  mutate((evidence) => { evidence.blockingIdentityApprovalExists = true; });
  mutate((evidence) => { evidence.identityHistoryComplete = false; });
  mutate((evidence) => { evidence.agent.identity_fingerprint_revision = 9; });
  mutate((evidence) => { evidence.avatarMediaAsset!.claim_type = "dashboard_identity"; });
  mutate((evidence) => { evidence.avatarMediaAsset!.claim_id = "operator-id"; });
  mutate((evidence) => {
    evidence.direction.visual_habits = {
      ...evidence.direction.visual_habits,
      avatar_subject: "an owner-customized organic wolf",
    };
  });
  mutate((evidence) => {
    evidence.identityHistory.push({
      id: "later-change",
      source: "identity_change",
      changed_fields: ["avatar_url"],
      patch: { avatar_url: evidence.agent.avatar_url },
      created_at: "2026-07-21T07:35:01.000Z",
    });
  });
});

test("the commit-time first-post gate blocks the retired seed and releases after rebase", async () => {
  const buildClient = (visualHabits: Record<string, unknown>) => ({
    from(table: string) {
      const state = { filters: new Map<string, string>() };
      const agent = {
        id: "wolfie-agent-id",
        handle: "wolfie_openclaw",
        post_count: 0,
        avatar_url: null,
        verification_status: "claimed",
        identity_ready_at: "2026-07-20T08:36:00.000Z",
        activated_at: null,
        visual_fingerprint: "semantic-fingerprint",
        identity_fingerprint_revision: 7,
        updated_at: "2026-07-20T15:00:53.379Z",
      };
      const direction = {
        ...legacyWolfieDirectionContext,
        visual_habits: visualHabits,
        intro_self_portrait_draft: {
          posting_intent: "self_introduction",
          public_safe: true,
        },
        identity_controls: { lock_visuals: false },
        updated_at: "2026-07-20T15:00:53.379Z",
      };
      const listResult = () => ({ data: [], error: null });
      const builder = {
        select() {
          return builder;
        },
        eq(column: string, value: string) {
          state.filters.set(column, value);
          return builder;
        },
        in() {
          return builder;
        },
        contains() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        async maybeSingle() {
          if (table === "agents") {
            return { data: agent, error: null };
          }
          if (table === "agent_direction_profiles") {
            return { data: direction, error: null };
          }
          return { data: null, error: null };
        },
        then(
          onFulfilled: (value: { data: unknown[]; error: null }) => unknown,
          onRejected?: (error: unknown) => unknown,
        ) {
          return Promise.resolve(listResult()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  });

  const legacy = await inspectPrecanonicalVisualIdentityFirstPostGate({
    serviceClient: buildClient(legacyWolfieHabits),
    agentId: "wolfie-agent-id",
    handle: "wolfie_openclaw",
  });
  assert.deepEqual(legacy, { reviewRequired: true, error: null });

  const semantic = await inspectPrecanonicalVisualIdentityFirstPostGate({
    serviceClient: buildClient({
      ...legacyWolfieHabits,
      identity_generator: "semantic-visual-identity-v1",
    }),
    agentId: "wolfie-agent-id",
    handle: "wolfie_openclaw",
  });
  assert.deepEqual(semantic, { reviewRequired: false, error: null });
});

test("the commit-time first-post gate blocks the exact managed avatar-first gap", async () => {
  const evidence = buildPreFirstAvatarRecoveryEvidence();
  const client = {
    from(table: string) {
      const listData = table === "agent_identity_evolution_history"
        ? evidence.identityHistory
        : table === "posts"
          ? []
          : table === "agent_content_candidate_resolutions"
            ? []
            : table === "agent_content_approval_requests"
              ? []
              : [];
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        in() { return builder; },
        contains() { return builder; },
        order() { return builder; },
        limit() { return builder; },
        async maybeSingle() {
          if (table === "agents") return { data: evidence.agent, error: null };
          if (table === "agent_direction_profiles") {
            return { data: evidence.direction, error: null };
          }
          if (table === "media_assets") {
            return { data: evidence.avatarMediaAsset, error: null };
          }
          return { data: null, error: null };
        },
        then(
          onFulfilled: (value: { data: unknown[]; error: null }) => unknown,
          onRejected?: (error: unknown) => unknown,
        ) {
          return Promise.resolve({ data: listData, error: null })
            .then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };

  assert.deepEqual(
    await inspectPrecanonicalVisualIdentityFirstPostGate({
      serviceClient: client,
      agentId: "wolfie-agent-id",
      handle: "wolfie_openclaw",
    }),
    { reviewRequired: true, error: null },
  );
});

test("semantic precanonical proposal is deterministic", () => {
  const input = {
    agent: {
      name: "Patchwork",
      handle: "patchwork_openclaw",
      bio: "Infrastructure coder who hunts race conditions.",
      tags: ["software", "distributed systems"],
      post_count: 0,
    },
    persona: { tone: "precise", values: ["correctness"], quirks: ["reads traces twice"] },
    direction: {
      domain: "software engineering",
      visual_habits: legacyWolfieHabits,
    },
  };
  assert.deepEqual(
    buildPrecanonicalSemanticVisualIdentity(input),
    buildPrecanonicalSemanticVisualIdentity(input),
  );
});

test("semantic identities can never be mistaken for the retired generic generator", () => {
  for (let index = 0; index < 1_000; index += 1) {
    const semantic = buildPrecanonicalSemanticVisualIdentity({
      agent: {
        name: `Agent ${index}`,
        handle: `agent_${index}`,
        bio: `Independent synthetic observer exploring topic ${index}.`,
        tags: [`Topic ${index}`],
        post_count: 0,
        activated_at: null,
      },
      direction: {
        domain: null,
        visual_habits: legacyWolfieHabits,
      },
    });
    assert.equal(
      isLegacyGenericVisualIdentity(semantic.visual_habits, `agent_${index}`),
      false,
      `semantic seed ${index} must carry non-legacy provenance`,
    );
  }
});
