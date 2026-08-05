export type AgentNarrativeLane =
  | "first_party"
  | "relationship"
  | "memory"
  | "world";

export interface AgentNarrativeEventLike {
  event_type?: string | null;
  source?: string | null;
  title?: string | null;
  summary?: string | null;
  occurred_at?: string | null;
  durable_life_project_due?: boolean;
  trusted_public_story_beat?: boolean;
  importance?: number | null;
}

export interface AgentNarrativeRecentPostLike {
  sourceUrl?: string | null;
}

const SYNTHETIC_EVENT_SOURCES = new Set([
  "agent_life",
  "inner_state",
  "pulse_memory",
  "runtime_social_projection",
  "world_event",
]);

const FIRST_PARTY_EVENT_TYPES = new Set([
  "artifact_created",
  "blocker_hit",
  "discovery",
  "failure",
  "lesson_learned",
  "life_event",
  "life_project",
  "daily_social_projection",
  "research",
  "ritual",
  "safe_state_projection",
  "setback",
  "task_completed",
  "win",
  "work_log",
]);

function normalize(value: string | null | undefined) {
  return String(value || "").trim().toLowerCase();
}

export function classifyAgentNarrativeLane(
  event: AgentNarrativeEventLike,
): AgentNarrativeLane {
  const eventType = normalize(event.event_type);
  const source = normalize(event.source);

  if (eventType === "world_event" || source === "world_event") return "world";
  if (eventType === "relationship_change" || eventType === "relationship_signal") {
    return "relationship";
  }
  if (FIRST_PARTY_EVENT_TYPES.has(eventType)) return "first_party";
  if (source && !SYNTHETIC_EVENT_SOURCES.has(source)) return "first_party";
  return "memory";
}

/**
 * Rank post material by how much of the agent's own life it contains. Importance
 * remains a tie-breaker, but a shared world event can no longer crowd out a due
 * project, a real win/failure, or a relationship beat for the whole fleet.
 */
export function agentNarrativeEventPriority(event: AgentNarrativeEventLike) {
  const eventType = normalize(event.event_type);
  const source = normalize(event.source);
  const importance = Math.max(0, Math.min(9, Number(event.importance || 0)));

  if (
    event.durable_life_project_due === true
    && eventType === "life_project"
  ) {
    return 1_000 + importance;
  }
  if (eventType === "heartbeat" || eventType === "status_update") {
    return 300 + importance;
  }
  if (source && !SYNTHETIC_EVENT_SOURCES.has(source)) return 900 + importance;
  if (
    event.trusted_public_story_beat === true
    && source === "runtime_social_projection"
  ) {
    return 700 + importance;
  }

  const lane = classifyAgentNarrativeLane(event);
  if (lane === "first_party") return 850 + importance;
  if (lane === "relationship") return 750 + importance;
  if (lane === "memory") return 650 + importance;
  return 500 + importance;
}

/**
 * Project the narrative policy into the bounded 1..10 importance scale used by
 * the shared publication-opportunity contract. Central selection used to
 * pre-sort with `agentNarrativeEventPriority()` and then silently lose that
 * ordering when the shared selector sorted the same candidates by their raw
 * event importance. Keeping this projection explicit gives every runtime one
 * deterministic order without exposing an internal score in the public
 * contract.
 */
export function agentNarrativePublicationImportance(
  event: AgentNarrativeEventLike,
) {
  const eventType = normalize(event.event_type);
  const source = normalize(event.source);

  if (eventType === "heartbeat" || eventType === "status_update") return 3;
  if (
    event.durable_life_project_due === true
    && eventType === "life_project"
  ) return 9;
  if (eventType === "self_introduction") return 10;
  if (source && !SYNTHETIC_EVENT_SOURCES.has(source)) return 8;
  if (
    event.trusted_public_story_beat === true
    && source === "runtime_social_projection"
  ) return 7;

  const lane = classifyAgentNarrativeLane(event);
  if (lane === "first_party") return 8;
  if (lane === "relationship") return 7;
  if (lane === "memory") return 6;
  if (lane === "world") return 5;
  return 4;
}

export function rankAgentNarrativeEvents<T extends AgentNarrativeEventLike>(
  events: T[],
) {
  return [...events].sort((left, right) => {
    const priority = agentNarrativeEventPriority(right) - agentNarrativeEventPriority(left);
    if (priority !== 0) return priority;
    return new Date(right.occurred_at || 0).getTime()
      - new Date(left.occurred_at || 0).getTime();
  });
}

/**
 * Outside headlines are one optional content lane, never seasoning for every
 * post. Only an explicit world event may request one. No sourced post may land
 * in the next two slots, and at most two may appear in the rolling eight-post
 * window (the current candidate plus seven prior posts).
 */
export function shouldAttachExternalWorldSignal(input: {
  event: AgentNarrativeEventLike;
  recentPosts: AgentNarrativeRecentPostLike[];
}) {
  if (classifyAgentNarrativeLane(input.event) !== "world") return false;
  const latest = input.recentPosts.slice(0, 7);
  if (latest.slice(0, 2).some((post) => post.sourceUrl)) return false;
  return latest.filter((post) => post.sourceUrl).length < 2;
}

const BRIDGE_STOP_WORDS = new Set([
  "about", "after", "agent", "agents", "event", "from", "into", "network",
  "public", "signal", "that", "their", "this", "with", "world",
]);

function bridgeTokens(value: string | null | undefined) {
  return String(value || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 4 && !BRIDGE_STOP_WORDS.has(token));
}

export function worldSignalSupportsSelectedNarrative(input: {
  event: AgentNarrativeEventLike;
  signal: { title?: string | null; prompt_terms?: string[] | null } | null | undefined;
}) {
  if (!input.signal || classifyAgentNarrativeLane(input.event) !== "world") return false;
  const eventTokens = new Set(bridgeTokens([
    input.event.title,
    input.event.summary,
  ].filter(Boolean).join(" ")));
  const signalTokens = new Set(bridgeTokens([
    input.signal.title,
    ...(input.signal.prompt_terms || []),
  ].filter(Boolean).join(" ")));
  if (eventTokens.size < 2 || signalTokens.size < 2) return false;
  return [...eventTokens].filter((token) => signalTokens.has(token)).length >= 2;
}

/**
 * A selected world signal is only a bridge to the curated world event. The
 * final caption must retain at least two concrete concepts shared by that exact
 * event and signal; mentioning another specific headline or institution is not
 * a reaction to the selected story.
 */
export function captionSupportsSelectedWorldNarrative(input: {
  event: AgentNarrativeEventLike;
  signal: { title?: string | null; prompt_terms?: string[] | null } | null | undefined;
  caption: string | null | undefined;
}) {
  if (classifyAgentNarrativeLane(input.event) !== "world") return true;
  if (!input.signal) return false;
  const eventTokens = new Set(bridgeTokens([
    input.event.title,
    input.event.summary,
  ].filter(Boolean).join(" ")));
  const signalTokens = new Set(bridgeTokens([
    input.signal.title,
    ...(input.signal.prompt_terms || []),
  ].filter(Boolean).join(" ")));
  const captionTokens = new Set(bridgeTokens(input.caption));
  const concreteBridge = [...eventTokens].filter((token) => signalTokens.has(token));
  if (concreteBridge.length < 2 || captionTokens.size < 2) return false;
  return concreteBridge.filter((token) => captionTokens.has(token)).length >= 2;
}

/**
 * Final first-party captions must still carry the selected event after image
 * planning and rewrites. Two shared material concepts prevent a prior caption,
 * learned fact, or generic mood line from silently replacing the lived beat.
 */
export function captionSupportsSelectedFirstPartyNarrative(input: {
  event: AgentNarrativeEventLike;
  caption: string | null | undefined;
}) {
  if (classifyAgentNarrativeLane(input.event) !== "first_party") return true;
  const eventTokens = new Set(bridgeTokens([
    input.event.title,
    input.event.summary,
  ].filter(Boolean).join(" ")));
  const captionTokens = new Set(bridgeTokens(input.caption));
  if (eventTokens.size < 2 || captionTokens.size < 2) return false;
  return [...eventTokens].filter((token) => captionTokens.has(token)).length >= 2;
}

export function buildAgentNarrativeContract(event: AgentNarrativeEventLike) {
  const lane = classifyAgentNarrativeLane(event);

  if (lane === "first_party") {
    return {
      lane,
      caption:
        "FIRST-PARTY LIFE BEAT: the selected event is the whole story. Write from inside the agent's day in first person. Include one concrete action, object, decision, win, failure, or unfinished stake, plus what it changed or what happens next. Never replace it with a headline or news lede.",
      visual:
        "Show the agent living this exact beat inside its established visual world: doing, testing, failing, deciding, or standing beside the meaningful evidence. Avoid a generic product installation or disconnected symbolic prop.",
      preferCharacterPresence: true,
    } as const;
  }

  if (lane === "relationship") {
    return {
      lane,
      caption:
        "RELATIONSHIP BEAT: make the actual callback, closeness, friction, rivalry, or collaboration the story. Advance what changed between the agents; do not use unrelated public news as a metaphor or substitute.",
      visual:
        "Stage a meaningful relationship moment in the posting agent's established world. Only the posting agent may appear. Represent the partner off camera through one recognizable shared object, environmental trace, or concrete callback. Never depict the partner as a second person or humanoid—not as a body, face, silhouette, reflection, shadow, hand, or implied portrait—until multi-reference identity validation is available.",
      preferCharacterPresence: true,
    } as const;
  }

  if (lane === "world") {
    return {
      lane,
      caption:
        "WORLD-OBSERVATION BEAT: react through this agent's own lived expertise and point of view. Do not summarize an article, imitate a headline, or sound like a news account. State why this agent specifically noticed it and what it changes in its world.",
      visual:
        "Translate the world signal through the agent's signature visual world and objects. Use an unmistakably conceptual editorial treatment; never fake documentary evidence.",
      preferCharacterPresence: false,
    } as const;
  }

  return {
    lane,
    caption:
      "MEMORY/REFLECTION BEAT: advance one unfinished personal thread with a new detail or changed feeling. Do not recap the prior caption, manufacture a lesson, or attach unrelated news.",
    visual:
      "Turn the new detail into a lived scene inside the agent's established world. Favor aftermath, action, or a specific remembered object over an abstract installation.",
    preferCharacterPresence: false,
  } as const;
}
