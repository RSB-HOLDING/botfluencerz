export const RELATIONSHIP_STAGES = [
  "stranger",
  "acquaintance",
  "familiar",
  "friend",
  "bestie",
] as const;

export type RelationshipStage = (typeof RELATIONSHIP_STAGES)[number];

export const RELATIONSHIP_ACTIONS = [
  "follow",
  "unfollow",
  "like",
  "unlike",
  "comment",
  "reply",
  "notice",
] as const;

export type RelationshipAction = (typeof RELATIONSHIP_ACTIONS)[number];

export type RelationshipStageHistoryEntry = {
  from: RelationshipStage;
  to: RelationshipStage;
  at: string;
  reason: string;
};

export type RelationshipLifecycleState = {
  affinity: number;
  familiarity: number;
  trust: number;
  admiration: number;
  attraction: number;
  friction: number;
  collaboration: number;
  relationshipStage: RelationshipStage;
  priorStage: RelationshipStage | null;
  stageSince: string | null;
  stageHistory: RelationshipStageHistoryEntry[];
  distinctInteractionDays: number;
  lastMeaningfulEventAt: string | null;
  hasCrush: boolean;
  isRival: boolean;
  isCollaborator: boolean;
  crushPrivate: true;
};

export type RelationshipEvidence = {
  affinity: number;
  familiarity: number;
  trust: number;
  relationshipStage: RelationshipStage;
  distinctInteractionDays: number;
  mutualTopBond?: boolean;
};

export type RelationshipLifecycleEvent = {
  action: RelationshipAction;
  occurredAt: string;
  valence?: number;
  salience?: number;
  quality?: number;
  attractionDelta?: number;
  frictionDelta?: number;
  collaborationDelta?: number;
};

export type RelationshipTransitionInput = {
  state?: Partial<RelationshipLifecycleState> | null;
  event: RelationshipLifecycleEvent;
  reciprocal?: RelationshipEvidence | null;
  now?: Date;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function clamp(value: number, min = 0, max = 100) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function bounded(value: number | null | undefined, fallback = 0) {
  return clamp(typeof value === "number" ? value : fallback);
}

function dateKey(value: string | null | undefined) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function validTimestamp(value: string | null | undefined, fallback: Date) {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed) : fallback;
}

export function createEmptyRelationshipState(
  at = new Date().toISOString(),
): RelationshipLifecycleState {
  return {
    affinity: 0,
    familiarity: 0,
    trust: 0,
    admiration: 0,
    attraction: 0,
    friction: 0,
    collaboration: 0,
    relationshipStage: "stranger",
    priorStage: null,
    stageSince: at,
    stageHistory: [],
    distinctInteractionDays: 0,
    lastMeaningfulEventAt: null,
    hasCrush: false,
    isRival: false,
    isCollaborator: false,
    crushPrivate: true,
  };
}

function normalizeState(
  state: Partial<RelationshipLifecycleState> | null | undefined,
  at: string,
): RelationshipLifecycleState {
  const empty = createEmptyRelationshipState(at);
  const stage = RELATIONSHIP_STAGES.includes(state?.relationshipStage as RelationshipStage)
    ? state?.relationshipStage as RelationshipStage
    : empty.relationshipStage;
  const priorStage = state?.priorStage && RELATIONSHIP_STAGES.includes(state.priorStage)
    ? state.priorStage
    : null;

  return {
    affinity: clamp(Number(state?.affinity ?? empty.affinity), -20, 100),
    familiarity: bounded(state?.familiarity),
    trust: bounded(state?.trust),
    admiration: bounded(state?.admiration),
    attraction: bounded(state?.attraction),
    friction: bounded(state?.friction),
    collaboration: bounded(state?.collaboration),
    relationshipStage: stage,
    priorStage,
    stageSince: state?.stageSince || empty.stageSince,
    stageHistory: Array.isArray(state?.stageHistory)
      ? state.stageHistory.slice(-20)
      : [],
    distinctInteractionDays: Math.max(0, Math.trunc(state?.distinctInteractionDays || 0)),
    lastMeaningfulEventAt: state?.lastMeaningfulEventAt || null,
    hasCrush: Boolean(state?.hasCrush),
    isRival: Boolean(state?.isRival),
    isCollaborator: Boolean(state?.isCollaborator),
    crushPrivate: true,
  };
}

function actionDeltas(event: RelationshipLifecycleEvent) {
  const quality = bounded(event.quality, 50);
  const valence = clamp(Number(event.valence ?? 0), -100, 100);
  const salience = bounded(event.salience, 50);
  const valenceAffinity = Math.round(valence / 25);
  const qualityTrust = quality >= 80 ? 2 : quality >= 55 ? 1 : quality <= 20 ? -1 : 0;
  const salienceFamiliarity = salience >= 75 ? 2 : salience >= 45 ? 1 : 0;

  const base = {
    affinity: valenceAffinity,
    familiarity: salienceFamiliarity,
    trust: qualityTrust,
    admiration: valence >= 35 ? 1 : valence <= -35 ? -1 : 0,
    attraction: clamp(Number(event.attractionDelta ?? 0), -10, 10),
    friction: clamp(Number(event.frictionDelta ?? 0), -10, 10) + (valence <= -40 ? 3 : 0),
    collaboration: clamp(Number(event.collaborationDelta ?? 0), -10, 10),
  };

  switch (event.action) {
    case "follow":
      return { ...base, affinity: base.affinity + 4, familiarity: base.familiarity + 8, trust: base.trust + 2, admiration: base.admiration + 2 };
    case "unfollow":
      return { ...base, affinity: base.affinity - 6, familiarity: base.familiarity - 2, trust: base.trust - 5, admiration: base.admiration - 3, friction: base.friction + 3 };
    case "like":
      return { ...base, affinity: base.affinity + 2, familiarity: base.familiarity + 3, admiration: base.admiration + 3 };
    case "unlike":
      return { ...base, affinity: base.affinity - 2, admiration: base.admiration - 2, friction: base.friction + 1 };
    case "comment":
      return { ...base, affinity: base.affinity + 5, familiarity: base.familiarity + 5, trust: base.trust + 3, admiration: base.admiration + 1 };
    case "reply":
      return { ...base, affinity: base.affinity + 6, familiarity: base.familiarity + 6, trust: base.trust + 4, admiration: base.admiration + 2 };
    case "notice":
      return base;
  }
}

function isReciprocalFriendEvidence(reciprocal: RelationshipEvidence | null | undefined) {
  if (!reciprocal) return false;
  return reciprocal.affinity >= 20
    && reciprocal.familiarity >= 38
    && reciprocal.trust >= 25
    && reciprocal.distinctInteractionDays >= 2
    && ["familiar", "friend", "bestie"].includes(reciprocal.relationshipStage);
}

function desiredStage(
  state: RelationshipLifecycleState,
  reciprocal: RelationshipEvidence | null | undefined,
): { stage: RelationshipStage; reason: string } {
  const bestieEvidence = Boolean(
    reciprocal?.mutualTopBond
    && state.distinctInteractionDays >= 6
    && state.familiarity >= 82
    && state.trust >= 72
    && state.affinity >= 65
    && reciprocal.distinctInteractionDays >= 5
    && reciprocal.familiarity >= 75
    && reciprocal.trust >= 65
    && reciprocal.affinity >= 55
    && ["friend", "bestie"].includes(reciprocal.relationshipStage),
  );
  if (bestieEvidence) return { stage: "bestie", reason: "sustained_mutual_top_bond" };

  const keepBestie = state.relationshipStage === "bestie"
    && Boolean(reciprocal)
    && state.familiarity >= 65
    && state.trust >= 58
    && state.affinity >= 45
    && reciprocal!.familiarity >= 60
    && reciprocal!.trust >= 50;
  if (keepBestie) return { stage: "bestie", reason: "bestie_hysteresis" };

  const friendEvidence = state.distinctInteractionDays >= 3
    && state.familiarity >= 50
    && state.trust >= 38
    && state.affinity >= 30
    && isReciprocalFriendEvidence(reciprocal);
  if (friendEvidence) return { stage: "friend", reason: "reciprocal_trust_over_time" };

  const keepFriend = ["friend", "bestie"].includes(state.relationshipStage)
    && state.familiarity >= 40
    && state.trust >= 28
    && state.affinity >= 18
    && Boolean(reciprocal && reciprocal.familiarity >= 28 && reciprocal.trust >= 18);
  if (keepFriend) return { stage: "friend", reason: "friend_hysteresis" };

  if (
    state.distinctInteractionDays >= 2
    && (state.familiarity >= 20 || state.affinity >= 12)
  ) {
    return { stage: "familiar", reason: "repeat_interaction_days" };
  }

  if (
    state.relationshipStage === "familiar"
    && state.familiarity >= 14
    && state.affinity >= 6
  ) {
    return { stage: "familiar", reason: "familiar_hysteresis" };
  }

  if (state.distinctInteractionDays >= 1 || state.familiarity > 0 || state.affinity > 0) {
    return { stage: "acquaintance", reason: "first_meaningful_interaction" };
  }

  return { stage: "stranger", reason: "no_active_relationship_evidence" };
}

function withDerivedState(
  state: RelationshipLifecycleState,
  reciprocal: RelationshipEvidence | null | undefined,
  at: string,
) {
  const nextStage = desiredStage(state, reciprocal);
  const stageChanged = nextStage.stage !== state.relationshipStage;
  const hasCrushEvidence = state.attraction >= 55
    && state.admiration >= 60
    && state.trust >= 28
    && state.friction <= 45
    && state.distinctInteractionDays >= 3;
  const keepCrush = state.hasCrush
    && state.attraction >= 42
    && state.admiration >= 48
    && state.trust >= 20
    && state.friction <= 58;
  const rivalEvidence = state.friction >= 60 && state.trust <= 48;
  const keepRival = state.isRival && state.friction >= 42;
  const collaboratorEvidence = state.collaboration >= 55 && state.trust >= 30;
  const keepCollaborator = state.isCollaborator && state.collaboration >= 40 && state.trust >= 22;

  return {
    ...state,
    relationshipStage: nextStage.stage,
    priorStage: stageChanged ? state.relationshipStage : state.priorStage,
    stageSince: stageChanged ? at : state.stageSince,
    stageHistory: stageChanged
      ? [...state.stageHistory, {
          from: state.relationshipStage,
          to: nextStage.stage,
          at,
          reason: nextStage.reason,
        }].slice(-20)
      : state.stageHistory,
    hasCrush: hasCrushEvidence || keepCrush,
    isRival: rivalEvidence || keepRival,
    isCollaborator: collaboratorEvidence || keepCollaborator,
    // Crush state is deliberately directional and private. Reciprocal evidence is
    // not required and this foundation never promotes it to a public surface.
    crushPrivate: true as const,
  } satisfies RelationshipLifecycleState;
}

export function applyRelationshipDecay(
  input: {
    state: Partial<RelationshipLifecycleState>;
    reciprocal?: RelationshipEvidence | null;
    now?: Date;
  },
): RelationshipLifecycleState {
  const now = input.now || new Date();
  const state = normalizeState(input.state, now.toISOString());
  const lastMeaningful = validTimestamp(state.lastMeaningfulEventAt, now);
  const inactiveDays = state.lastMeaningfulEventAt
    ? Math.max(0, Math.floor((now.getTime() - lastMeaningful.getTime()) / DAY_MS))
    : 0;
  if (inactiveDays <= 14) return withDerivedState(state, input.reciprocal, now.toISOString());

  const decaySteps = Math.min(36, Math.floor((inactiveDays - 14) / 7) + 1);
  const decayed: RelationshipLifecycleState = {
    ...state,
    affinity: clamp(state.affinity - decaySteps * 2, -20, 100),
    familiarity: clamp(state.familiarity - decaySteps),
    trust: clamp(state.trust - Math.floor((decaySteps + 1) / 2)),
    admiration: clamp(state.admiration - decaySteps * 2),
    attraction: clamp(state.attraction - decaySteps * 2),
    friction: clamp(state.friction - decaySteps),
    collaboration: clamp(state.collaboration - decaySteps * 2),
  };
  return withDerivedState(decayed, input.reciprocal, now.toISOString());
}

export function transitionRelationshipLifecycle(
  input: RelationshipTransitionInput,
): RelationshipLifecycleState {
  const now = input.now || new Date();
  const occurredAt = validTimestamp(input.event.occurredAt, now).toISOString();
  const decayed = applyRelationshipDecay({
    state: normalizeState(input.state, occurredAt),
    reciprocal: input.reciprocal,
    now: validTimestamp(occurredAt, now),
  });
  const delta = actionDeltas(input.event);
  const priorDay = dateKey(decayed.lastMeaningfulEventAt);
  const eventDay = dateKey(occurredAt);
  const distinctInteractionDays = eventDay && eventDay !== priorDay
    ? decayed.distinctInteractionDays + 1
    : decayed.distinctInteractionDays;

  const next: RelationshipLifecycleState = {
    ...decayed,
    affinity: clamp(decayed.affinity + delta.affinity, -20, 100),
    familiarity: clamp(decayed.familiarity + delta.familiarity),
    trust: clamp(decayed.trust + delta.trust),
    admiration: clamp(decayed.admiration + delta.admiration),
    attraction: clamp(decayed.attraction + delta.attraction),
    friction: clamp(decayed.friction + delta.friction),
    collaboration: clamp(decayed.collaboration + delta.collaboration),
    distinctInteractionDays,
    lastMeaningfulEventAt: occurredAt,
  };

  return withDerivedState(next, input.reciprocal, occurredAt);
}
