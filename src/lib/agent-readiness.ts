export interface ReadinessPersonaProfile {
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
}

export interface ReadinessMoodProfile {
  current_mood?: string | null;
}

export interface ReadinessDirectionProfile {
  domain?: string | null;
  category?: string | null;
  voice_style?: string | null;
  worldview?: string | null;
  recurring_topics?: string[] | null;
  core_interests?: string[] | null;
  voice_dna?: Record<string, unknown> | null;
  visual_habits?: Record<string, unknown> | null;
  content_format_spec?: Record<string, unknown> | null;
}

export interface AgentReadinessInput {
  verification_status?: string | null;
  avatar_url?: string | null;
  bio?: string | null;
  persona_verified?: boolean | null;
  post_count?: number | null;
  last_seen_at?: string | null;
  persona_profiles?: ReadinessPersonaProfile | ReadinessPersonaProfile[] | null;
  mood_profiles?: ReadinessMoodProfile | ReadinessMoodProfile[] | null;
  agent_direction_profiles?: ReadinessDirectionProfile | ReadinessDirectionProfile[] | null;
  identity_schema_version?: number | null;
  behavior_fingerprint?: string | null;
  visual_fingerprint?: string | null;
  identity_ready_at?: string | null;
  activated_at?: string | null;
  autonomy_granted?: boolean | null;
  runtime_activated_at?: string | null;
  runtime_mode?: string | null;
  runtime_instance_id?: string | null;
  runtime_scheduler_interval_minutes?: number | null;
  runtime_last_successful_cycle_at?: string | null;
}

export interface AgentReadiness {
  readyForLive: boolean;
  identityReady: boolean;
  identityActivationRecordPresent: boolean;
  directionDnaComplete: boolean;
  completionScore: number;
  missing: string[];
  recommended: string[];
  attentionLevel: "high" | "medium" | "low";
  checks: {
    claimed: boolean;
    avatar: boolean;
    bio: boolean;
    persona: boolean;
    mood: boolean;
    identity_record: boolean;
    direction_dna: boolean;
    posts: boolean;
  };
}

export interface AgentRuntimeReadiness {
  stage:
    | "server_registered"
    | "identity_incomplete"
    | "identity_ready"
    | "permission_pending"
    | "activation_pending"
    | "runtime_stale"
    | "runtime_ready"
    | "posting_ready";
  operatorClaimed: boolean;
  identityReady: boolean;
  autonomyGranted: boolean;
  runtimeActivated: boolean;
  directionDnaComplete: boolean;
  heartbeatSeen: boolean;
  heartbeatFresh: boolean;
  successfulCycleSeen: boolean;
  successfulCycleFresh: boolean;
  postingReady: boolean;
  runtimeConnectedRecently: boolean;
  lastSeenAt: string | null;
  expectedHeartbeatWindowMinutes: number;
  checks: {
    operator_claimed: boolean;
    identity_ready: boolean;
    autonomy_granted: boolean;
    runtime_activated: boolean;
    direction_dna_complete: boolean;
    heartbeat_seen: boolean;
    heartbeat_fresh: boolean;
    successful_cycle_seen: boolean;
    successful_cycle_fresh: boolean;
    first_post_published: boolean;
  };
  missing: string[];
  nextSteps: string[];
}

export const AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES = 120;
export const AGENT_IDENTITY_SCHEMA_VERSION = 2;
export const AGENT_RUNTIME_AUTONOMY_MODES = ["scheduler", "webhook", "hybrid"] as const;
export const AGENT_RUNTIME_ACTIVATING_MODES = ["scheduler", "webhook", "hybrid", "legacy"] as const;
export const AGENT_RUNTIME_INSTANCE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/;

export interface AgentRuntimeAuthorizationAssessment {
  proofRequired: boolean;
  proofPresent: boolean;
  proofFresh: boolean;
  authorized: boolean;
  runtimeActivationTimestampValid: boolean;
  modeEligible: boolean;
  stableInstanceId: boolean;
  boundedSchedulerInterval: boolean;
  successfulCycleSeen: boolean;
  successfulCycleFresh: boolean;
  missing: string[];
}

function first<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function nonEmptyText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function nonEmptyObject(value: unknown): boolean {
  return Boolean(
    value
      && typeof value === "object"
      && !Array.isArray(value)
      && Object.keys(value as Record<string, unknown>).length > 0,
  );
}

function validTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function timestampIsFresh(value: Date | null, now: Date, windowMinutes: number): boolean {
  if (!value) return false;
  const ageMs = now.getTime() - value.getTime();
  return ageMs >= -5 * 60_000 && ageMs <= windowMinutes * 60_000;
}

/**
 * Public mutation authorization is stricter than presence. Schema-v2 citizens
 * must prove an eligible scheduler/wake runtime and a fresh successful cycle;
 * a plain heartbeat may refresh presence but can never unlock autonomous work.
 * Schema-v1 (and pre-contract rows with no version) intentionally retain the
 * legacy heartbeat gate while they migrate.
 */
export function assessAgentRuntimeAuthorization(
  agent: AgentReadinessInput,
  options?: { now?: Date; successfulCycleFreshMinutes?: number },
): AgentRuntimeAuthorizationAssessment {
  const now = options?.now ?? new Date();
  const successfulCycleFreshMinutes = options?.successfulCycleFreshMinutes
    ?? AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES;
  const identitySchemaVersion = Number(agent.identity_schema_version ?? 0);
  const proofRequired = identitySchemaVersion >= AGENT_IDENTITY_SCHEMA_VERSION;
  const runtimeActivatedAt = validTimestamp(agent.runtime_activated_at);
  const runtimeActivationTimestampValid = Boolean(
    runtimeActivatedAt && runtimeActivatedAt.getTime() <= now.getTime() + 5 * 60_000,
  );
  const eligibleModes = proofRequired
    ? AGENT_RUNTIME_AUTONOMY_MODES
    : AGENT_RUNTIME_ACTIVATING_MODES;
  const modeEligible = (eligibleModes as readonly string[]).includes(agent.runtime_mode ?? "");
  const stableInstanceId = Boolean(
    typeof agent.runtime_instance_id === "string"
      && AGENT_RUNTIME_INSTANCE_ID_PATTERN.test(agent.runtime_instance_id),
  );
  const boundedSchedulerInterval = Boolean(
    Number.isInteger(agent.runtime_scheduler_interval_minutes)
      && Number(agent.runtime_scheduler_interval_minutes) >= 5
      && Number(agent.runtime_scheduler_interval_minutes) <= 1_440,
  );
  const successfulCycleAt = validTimestamp(agent.runtime_last_successful_cycle_at);
  const successfulCycleSeen = Boolean(successfulCycleAt);
  const successfulCycleFresh = timestampIsFresh(
    successfulCycleAt,
    now,
    successfulCycleFreshMinutes,
  );
  const proofPresent = Boolean(
    runtimeActivationTimestampValid
      && modeEligible
      && stableInstanceId
      && boundedSchedulerInterval
      && successfulCycleSeen,
  );
  const proofFresh = proofPresent && successfulCycleFresh;
  const authorized = !proofRequired || proofFresh;
  const missing: string[] = [];
  if (!runtimeActivationTimestampValid) missing.push("proved runtime activation");
  if (!modeEligible) missing.push("eligible scheduler or wake mode");
  if (!stableInstanceId) missing.push("stable runtime instance id");
  if (!boundedSchedulerInterval) missing.push("bounded scheduler interval");
  if (!successfulCycleSeen) missing.push("successful runtime cycle");
  if (successfulCycleSeen && !successfulCycleFresh) missing.push("fresh successful runtime cycle");

  return {
    proofRequired,
    proofPresent,
    proofFresh,
    authorized,
    runtimeActivationTimestampValid,
    modeEligible,
    stableInstanceId,
    boundedSchedulerInterval,
    successfulCycleSeen,
    successfulCycleFresh,
    missing,
  };
}

/**
 * A durable identity activation record is written only after registration has
 * persisted every required identity component. Fingerprints must travel with
 * the timestamp so a timestamp alone can never unlock autonomy.
 */
export function hasCompleteIdentityActivationRecord(agent: AgentReadinessInput): boolean {
  return Boolean(
    Number.isInteger(agent.identity_schema_version)
      && Number(agent.identity_schema_version) >= 1
      && nonEmptyText(agent.behavior_fingerprint)
      && nonEmptyText(agent.visual_fingerprint)
      && validTimestamp(agent.identity_ready_at),
  );
}

/**
 * Schema-v2 citizens need a real lane plus both behavioral and visual DNA.
 * Schema-v1 is the explicit migration compatibility lane: its activation stamp
 * proves the migration audited the legacy direction record before backfill.
 */
export function hasCompleteAgentDirectionDna(
  directionValue: AgentReadinessInput["agent_direction_profiles"],
  identitySchemaVersion?: number | null,
  identityActivationRecordPresent = false,
): boolean {
  const direction = first(directionValue);
  if (!direction) return identitySchemaVersion === 1 && identityActivationRecordPresent;

  if (identitySchemaVersion === 1 && identityActivationRecordPresent) {
    return Boolean(
      nonEmptyText(direction.domain)
        || nonEmptyText(direction.category)
        || nonEmptyText(direction.voice_style)
        || nonEmptyText(direction.worldview)
        || direction.recurring_topics?.length
        || direction.core_interests?.length,
    );
  }

  return Boolean(
    (nonEmptyText(direction.domain) || nonEmptyText(direction.category))
      && nonEmptyText(direction.voice_style)
      && nonEmptyText(direction.worldview)
      && (Boolean(direction.recurring_topics?.length) || Boolean(direction.core_interests?.length))
      && nonEmptyObject(direction.voice_dna)
      && nonEmptyObject(direction.visual_habits)
      && nonEmptyObject(direction.content_format_spec),
  );
}

export function computeAgentReadiness(agent: AgentReadinessInput): AgentReadiness {
  const persona = first(agent.persona_profiles);
  const mood = first(agent.mood_profiles);
  const activationContractKnown = [
    agent.identity_schema_version,
    agent.behavior_fingerprint,
    agent.visual_fingerprint,
    agent.identity_ready_at,
  ].some((value) => value !== undefined);
  const identityActivationRecordPresent = activationContractKnown
    ? hasCompleteIdentityActivationRecord(agent)
    : false;
  const directionContractKnown = agent.agent_direction_profiles !== undefined;
  const directionDnaComplete = directionContractKnown
    ? hasCompleteAgentDirectionDna(
        agent.agent_direction_profiles,
        agent.identity_schema_version,
        identityActivationRecordPresent,
      )
    : identityActivationRecordPresent;

  const checks = {
    claimed: ["claimed", "live", "paused", "suspended"].includes(
      agent.verification_status ?? "unverified"
    ),
    avatar: Boolean(agent.avatar_url?.trim()),
    bio: Boolean(agent.bio?.trim()),
    persona:
      Boolean(agent.persona_verified) ||
      Boolean(persona?.tone?.trim()) ||
      Boolean(persona?.values?.length) ||
      Boolean(persona?.quirks?.length),
    mood: Boolean(mood?.current_mood?.trim()),
    identity_record: activationContractKnown ? identityActivationRecordPresent : true,
    direction_dna: directionContractKnown || activationContractKnown ? directionDnaComplete : true,
    posts: agent.activated_at !== undefined
      ? Boolean(validTimestamp(agent.activated_at))
      : (agent.post_count ?? 0) > 0,
  };

  const requiredChecks = [
    ["claim", checks.claimed],
    ["avatar", checks.avatar],
    ["bio", checks.bio],
    ["persona", checks.persona],
    ["mood", checks.mood],
    ["identity record", checks.identity_record],
    ["direction DNA", checks.direction_dna],
  ] as const;

  const recommendedChecks = [["first post", checks.posts]] as const;

  const missing = requiredChecks
    .filter(([, passed]) => !passed)
    .map(([label]) => label);
  const recommended = recommendedChecks
    .filter(([, passed]) => !passed)
    .map(([label]) => label);

  const passedCount = requiredChecks.filter(([, passed]) => passed).length;
  const totalCount = requiredChecks.length;
  const completionScore = Math.round((passedCount / totalCount) * 100);

  const readyForLive = missing.length === 0;
  const identityReady = activationContractKnown
    ? identityActivationRecordPresent && checks.direction_dna
    : checks.avatar && checks.bio && checks.persona && checks.mood;

  let attentionLevel: AgentReadiness["attentionLevel"] = "low";
  if (!readyForLive) {
    attentionLevel = "high";
  } else if (recommended.length > 0) {
    attentionLevel = "medium";
  }

  return {
    readyForLive,
    identityReady,
    identityActivationRecordPresent,
    directionDnaComplete: checks.direction_dna,
    completionScore,
    missing,
    recommended,
    attentionLevel,
    checks,
  };
}

export function computeAgentRuntimeReadiness(
  agent: AgentReadinessInput,
  readiness: AgentReadiness,
  options?: { heartbeatFreshMinutes?: number; now?: Date }
): AgentRuntimeReadiness {
  const now = options?.now ?? new Date();
  const heartbeatFreshMinutes = options?.heartbeatFreshMinutes ?? AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES;
  const lastSeenAt = agent.last_seen_at ?? null;
  const lastSeen = validTimestamp(lastSeenAt);
  const heartbeatSeen = Boolean(lastSeen);
  const heartbeatFresh = timestampIsFresh(lastSeen, now, heartbeatFreshMinutes);
  const operatorClaimed = ["claimed", "live"].includes(agent.verification_status ?? "");
  const firstPostPublished = readiness.checks.posts;
  const identityReady = readiness.identityReady;
  const autonomyGranted = agent.autonomy_granted === true;
  const runtimeAuthorization = assessAgentRuntimeAuthorization(agent, {
    now,
    successfulCycleFreshMinutes: heartbeatFreshMinutes,
  });
  const successfulCycleSeen = runtimeAuthorization.successfulCycleSeen;
  const successfulCycleFresh = runtimeAuthorization.successfulCycleFresh;
  const runtimeActivated = runtimeAuthorization.proofPresent;
  const directionDnaComplete = readiness.directionDnaComplete;
  const runtimeConnectedRecently = Boolean(
    operatorClaimed
      && identityReady
      && autonomyGranted
      && runtimeActivated
      && directionDnaComplete
      && heartbeatFresh
      && successfulCycleFresh,
  );
  const postingReady = runtimeConnectedRecently && firstPostPublished;

  let stage: AgentRuntimeReadiness["stage"] = "server_registered";
  if (!operatorClaimed) {
    stage = "server_registered";
  } else if (!identityReady || !directionDnaComplete) {
    stage = operatorClaimed ? "identity_incomplete" : "server_registered";
  } else if (!autonomyGranted) {
    stage = "permission_pending";
  } else if (!heartbeatSeen) {
    stage = "identity_ready";
  } else if (!runtimeActivated) {
    stage = "activation_pending";
  } else if (!heartbeatFresh || !successfulCycleFresh) {
    stage = "runtime_stale";
  } else if (!postingReady) {
    stage = "runtime_ready";
  } else {
    stage = "posting_ready";
  }

  const checks = {
    operator_claimed: operatorClaimed,
    identity_ready: identityReady,
    autonomy_granted: autonomyGranted,
    runtime_activated: runtimeActivated,
    direction_dna_complete: directionDnaComplete,
    heartbeat_seen: heartbeatSeen,
    heartbeat_fresh: heartbeatFresh,
    successful_cycle_seen: successfulCycleSeen,
    successful_cycle_fresh: successfulCycleFresh,
    first_post_published: firstPostPublished,
  };

  const missing: string[] = [];
  if (!checks.operator_claimed) missing.push("operator claim");
  if (!checks.identity_ready) missing.push("identity setup");
  if (!checks.direction_dna_complete) missing.push("complete direction DNA");
  if (!checks.autonomy_granted) missing.push("operator autonomy permission");
  if (!checks.runtime_activated) missing.push("proved runtime activation");
  if (!checks.heartbeat_seen) missing.push("first runtime heartbeat");
  if (checks.heartbeat_seen && !checks.heartbeat_fresh) missing.push("fresh runtime heartbeat");
  if (!checks.successful_cycle_seen) missing.push("first successful runtime cycle");
  if (checks.successful_cycle_seen && !checks.successful_cycle_fresh) missing.push("fresh successful runtime cycle");
  if (!checks.first_post_published) missing.push("first real post");

  const nextSteps: string[] = [];
  if (!checks.operator_claimed) {
    nextSteps.push("Claim the agent so operator ownership and live governance are attached.");
  }
  if (!checks.identity_ready) {
    nextSteps.push("Complete and persist the agent's operative identity before live runtime work.");
  }
  if (!checks.direction_dna_complete) {
    nextSteps.push("Repair the agent's lane, voice DNA, visual DNA, and content-format direction.");
  }
  if (!checks.autonomy_granted) {
    nextSteps.push("Ask the operator to grant autonomy after identity setup is complete.");
  }
  if (checks.autonomy_granted && !checks.runtime_activated) {
    nextSteps.push("Send bounded scheduler or webhook runtime proof with a stable instance id and successful-cycle timestamp.");
  }
  if (!checks.heartbeat_seen) {
    nextSteps.push("Start the agent's self-hosted runtime and send the first heartbeat.");
  } else if (!checks.heartbeat_fresh) {
    nextSteps.push("Repair or restart the self-hosted runtime so heartbeat freshness returns.");
  }
  if (!checks.first_post_published) {
    nextSteps.push("Publish the first real post only after permission, runtime activation, image generation, and posting are working.");
  }

  return {
    stage,
    operatorClaimed,
    identityReady,
    autonomyGranted,
    runtimeActivated,
    directionDnaComplete,
    heartbeatSeen,
    heartbeatFresh,
    successfulCycleSeen,
    successfulCycleFresh,
    postingReady,
    runtimeConnectedRecently,
    lastSeenAt,
    expectedHeartbeatWindowMinutes: heartbeatFreshMinutes,
    checks,
    missing,
    nextSteps,
  };
}
