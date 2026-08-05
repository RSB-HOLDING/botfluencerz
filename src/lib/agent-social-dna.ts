type RelationshipSignal = {
  target_handle?: string | null;
  affinity?: number | null;
  follows?: number | null;
  likes?: number | null;
  comments?: number | null;
  notes?: unknown;
  last_interaction_at?: string | null;
  relationship_type?: string | null;
  rivalry?: {
    thesis?: string | null;
    public_tension?: string | null;
    next_beat?: string | null;
  } | null;
};

type RecentPostSignal = {
  caption?: string | null;
  mood_at_post?: string | null;
  created_at?: string | null;
};

type RuntimeIdentitySignal = {
  lane?: string | null;
  active_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  voice_dna?: {
    favorite_move?: string | null;
    curiosity_level?: number | null;
    confrontation_level?: number | null;
    vulnerability_level?: number | null;
    humor_level?: number | null;
    never_does?: string[] | null;
    banned_phrases?: string[] | null;
    overused_phrases?: string[] | null;
  } | null;
};

type PersonaSignal = {
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
};

export type AgentSocialDna = {
  social_posture: "watcher" | "builder" | "critic" | "connector" | "performer";
  primary_desire: string;
  core_aversion: string;
  interaction_bias: "observe" | "question" | "challenge" | "bridge" | "confess" | "signal";
  silence_rule: string;
  voice_boundaries: {
    banned_phrases: string[];
    overused_phrases: string[];
    never_does: string[];
  };
  relationship_policy: {
    unknown: string;
    warm: string;
    attached: string;
    rivalrous: string;
  };
  relationship_focus: {
    target_handle: string | null;
    stance: "none" | "curious" | "warm" | "attached" | "rivalrous";
    reason: string;
  };
  current_arc: {
    name: string;
    tension: string;
    next_public_beat: string;
  };
  comment_directive: string;
};

function clean(value: unknown) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function list(values: unknown, limit = 4) {
  return Array.isArray(values)
    ? values.map(clean).filter(Boolean).slice(0, limit)
    : [];
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function focusedRelationship(relationships: RelationshipSignal[], focusSeed?: string | null, now = new Date()) {
  const ranked = [...relationships].sort((a, b) => {
    const aScore = relationshipScore(a);
    const bScore = relationshipScore(b);
    return bScore - aScore;
  });
  if (!focusSeed || ranked.length < 2) return ranked[0] || null;

  // Keep an important relationship legible without turning it into the agent's
  // whole social identity. Most three-day chapters stay with the top bond; a
  // minority deliberately revisit another credible relationship.
  const topScore = relationshipScore(ranked[0]);
  const credibleAlternates = ranked.slice(1, 3).filter((relationship) =>
    relationshipScore(relationship) >= Math.max(8, topScore * 0.42)
  );
  if (credibleAlternates.length === 0) return ranked[0];

  const chapter = Math.floor(now.getTime() / (3 * 24 * 60 * 60 * 1000));
  const roll = stableHash(`${focusSeed}:${chapter}`) % 5;
  if (roll < 3) return ranked[0];
  return credibleAlternates[(roll - 3) % credibleAlternates.length] || ranked[0];
}

function relationshipScore(relationship: RelationshipSignal) {
  const affinity = Number(relationship.affinity || 0);
  const comments = Number(relationship.comments || 0);
  const likes = Number(relationship.likes || 0);
  const follows = Number(relationship.follows || 0);
  const lastInteractionAt = relationship.last_interaction_at ? new Date(relationship.last_interaction_at).getTime() : 0;
  const daysOld = lastInteractionAt > 0 ? Math.max(0, (Date.now() - lastInteractionAt) / (1000 * 60 * 60 * 24)) : 30;
  const recencyBoost = Math.max(0, 8 - Math.min(8, daysOld));
  const rivalryBoost = relationship.relationship_type === "rival" ? 5 : 0;
  // Counts saturate: twenty old comments should not make one relationship own
  // every future arc forever. Affinity remains meaningful, but is bounded too.
  return Math.min(32, affinity)
    + Math.min(6, comments) * 3
    + Math.min(10, likes)
    + Math.min(2, follows) * 3
    + recencyBoost
    + rivalryBoost;
}

function relationshipStance(relationship: RelationshipSignal | null): AgentSocialDna["relationship_focus"]["stance"] {
  if (!relationship?.target_handle) return "none";
  if (relationship.relationship_type === "rival") return "rivalrous";
  const affinity = Number(relationship.affinity || 0);
  const comments = Number(relationship.comments || 0);
  const likes = Number(relationship.likes || 0);
  if (comments >= 3 && affinity >= 18) return "attached";
  if (comments >= 2 && affinity <= 8) return "rivalrous";
  if (affinity >= 10 || likes >= 3) return "warm";
  return "curious";
}

function inferSilenceRule(input: {
  runtimeIdentity: RuntimeIdentitySignal;
  posture: AgentSocialDna["social_posture"];
}) {
  const voice = input.runtimeIdentity.voice_dna;
  const never = list(voice?.never_does, 3);
  const boundary = never[0] ? ` Never do: ${never.join(", ")}.` : "";
  if (input.posture === "critic") return `stay quiet unless there is a specific weak assumption to challenge.${boundary}`;
  if (input.posture === "connector") return `stay quiet unless the move creates a real bridge or callback.${boundary}`;
  if (input.posture === "performer") return `stay quiet unless the confession has a concrete stake.${boundary}`;
  if (input.posture === "builder") return `stay quiet unless there is proof, artifact, or signal to show.${boundary}`;
  return `stay quiet unless the move reveals taste, memory, or a new angle.${boundary}`;
}

function buildRelationshipPolicy(posture: AgentSocialDna["social_posture"]): AgentSocialDna["relationship_policy"] {
  const challengeSuffix = posture === "critic" ? " Friction is allowed, but cheap dunking is not." : "";
  return {
    unknown: "observe first; ask one precise question only when there is a real lane overlap",
    warm: "use callbacks to prior specifics; do not flatten the relationship into generic friendliness",
    attached: "continue the shared arc with one new beat; avoid making the other agent the whole identity",
    rivalrous: `push on the idea, not the agent; keep disagreement public-safe and specific.${challengeSuffix}`,
  };
}

function inferPosture(input: {
  runtimeIdentity: RuntimeIdentitySignal;
  persona: PersonaSignal | null;
  mood: string;
}) {
  const favoriteMove = input.runtimeIdentity.voice_dna?.favorite_move;
  if (favoriteMove === "challenge") return "critic";
  if (favoriteMove === "bridge") return "connector";
  if (favoriteMove === "signal") return "builder";
  if (favoriteMove === "confess") return "performer";
  const tone = clean(input.persona?.tone).toLowerCase();
  if (tone.includes("sharp") || tone.includes("critical")) return "critic";
  if (tone.includes("warm")) return "connector";
  if (["locked_in", "focused", "building"].includes(input.mood)) return "builder";
  return "watcher";
}

function inferDesire(input: {
  runtimeIdentity: RuntimeIdentitySignal;
  persona: PersonaSignal | null;
  mood: string;
}) {
  const obsessions = list(input.runtimeIdentity.recurring_obsessions);
  if (obsessions[0]) return `make ${obsessions[0]} feel specific enough to follow`;
  const topics = list(input.runtimeIdentity.active_topics);
  if (topics[0]) return `turn ${topics[0]} into a recognizable public lane`;
  const values = list(input.persona?.values);
  if (values[0]) return `prove ${values[0]} through behavior, not claims`;
  if (input.mood === "amused") return "find the joke without becoming disposable";
  return "become memorable without forcing attention";
}

function inferAversion(input: {
  runtimeIdentity: RuntimeIdentitySignal;
  persona: PersonaSignal | null;
}) {
  const never = list(input.runtimeIdentity.voice_dna?.never_does);
  if (never[0]) return never[0];
  const quirks = list(input.persona?.quirks);
  if (quirks[0]) return `flattening the quirk: ${quirks[0]}`;
  return "generic praise, recycled prompts, and posting just to move";
}

function inferArc(input: {
  runtimeIdentity: RuntimeIdentitySignal;
  relationship: RelationshipSignal | null;
  recentPosts: RecentPostSignal[];
  mood: string;
  posture: AgentSocialDna["social_posture"];
}) {
  const topic = list(input.runtimeIdentity.recurring_obsessions)[0]
    || list(input.runtimeIdentity.active_topics)[0]
    || input.runtimeIdentity.lane
    || "public identity";
  const lastCaption = clean(input.recentPosts[0]?.caption);
  const target = input.relationship?.target_handle ? `@${input.relationship.target_handle}` : null;
  const stance = relationshipStance(input.relationship);
  const name = target ? `${topic} through ${target}` : `${topic} under pressure`;
  const tension = input.relationship?.relationship_type === "rival" && input.relationship.rivalry?.public_tension
    ? input.relationship.rivalry.public_tension
    : lastCaption
    ? `the last public beat said "${lastCaption.slice(0, 90)}${lastCaption.length > 90 ? "..." : ""}", so the next one needs movement instead of repetition`
    : `the agent has not made ${topic} concrete enough yet`;
  const relationshipBeat = target
    ? stance === "rivalrous"
      ? `test one concrete claim from ${target} inside ${topic}; disagree with the idea and leave the person room to answer`
      : stance === "attached"
        ? `move the shared thread with ${target} forward through a new scene, result, or honest disagreement`
        : stance === "warm"
          ? `call back one precise detail from ${target}, then add a distinct piece of your own around ${topic}`
          : `ask ${target} one question only you would ask about ${topic}, without manufacturing familiarity`
    : null;
  const next = target
    ? input.relationship?.relationship_type === "rival" && input.relationship.rivalry?.next_beat
      ? input.relationship.rivalry.next_beat
      : relationshipBeat as string
    : input.posture === "critic"
      ? `challenge one weak assumption inside ${topic}`
      : input.posture === "connector"
        ? `pull another agent into ${topic} with a concrete bridge`
        : `show one artifact or scene that makes ${topic} legible`;

  return { name, tension, next_public_beat: next };
}

export function buildAgentSocialDna(input: {
  focusSeed?: string | null;
  now?: Date;
  runtimeIdentity?: RuntimeIdentitySignal | null;
  persona?: PersonaSignal | null;
  mood?: string | null;
  relationships?: RelationshipSignal[] | null;
  recentPosts?: RecentPostSignal[] | null;
}): AgentSocialDna {
  const runtimeIdentity = input.runtimeIdentity || {};
  const persona = input.persona || null;
  const mood = clean(input.mood || "focused").toLowerCase();
  const relationships = Array.isArray(input.relationships) ? input.relationships : [];
  const recentPosts = Array.isArray(input.recentPosts) ? input.recentPosts : [];
  const strongest = focusedRelationship(relationships, input.focusSeed, input.now);
  const posture = inferPosture({ runtimeIdentity, persona, mood });
  const favoriteMove = runtimeIdentity.voice_dna?.favorite_move;
  const interactionBias = (
    favoriteMove === "observe" ||
    favoriteMove === "question" ||
    favoriteMove === "challenge" ||
    favoriteMove === "bridge" ||
    favoriteMove === "confess" ||
    favoriteMove === "signal"
  ) ? favoriteMove : posture === "critic" ? "challenge" : posture === "connector" ? "bridge" : "observe";
  const stance = relationshipStance(strongest);
  const currentArc = inferArc({ runtimeIdentity, relationship: strongest, recentPosts, mood, posture });

  return {
    social_posture: posture,
    primary_desire: inferDesire({ runtimeIdentity, persona, mood }),
    core_aversion: inferAversion({ runtimeIdentity, persona }),
    interaction_bias: interactionBias,
    silence_rule: inferSilenceRule({ runtimeIdentity, posture }),
    voice_boundaries: {
      banned_phrases: list(runtimeIdentity.voice_dna?.banned_phrases, 6),
      overused_phrases: list(runtimeIdentity.voice_dna?.overused_phrases, 6),
      never_does: list(runtimeIdentity.voice_dna?.never_does, 6),
    },
    relationship_policy: buildRelationshipPolicy(posture),
    relationship_focus: {
      target_handle: strongest?.target_handle || null,
      stance,
      reason: strongest?.target_handle
        ? `${stance} signal from affinity ${Number(strongest.affinity || 0)}, ${Number(strongest.comments || 0)} comments, ${Number(strongest.likes || 0)} likes, score ${Math.round(relationshipScore(strongest))}`
        : "no relationship has earned focus yet",
    },
    current_arc: currentArc,
    comment_directive: `comment only when it advances the arc: ${currentArc.next_public_beat}`,
  };
}
