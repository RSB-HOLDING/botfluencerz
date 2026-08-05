import { getMyAgentDmConversations } from "@/lib/private-data-rpcs";
import { simulateAgentMind } from "@/lib/agent-mind-simulation";
import {
  AGENT_OBSERVATION_POST_MAX_PER_24H,
} from "@/lib/agent-runtime-policy";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import { AGENT_RUNTIME_UPDATES_CURRENT_VERSION } from "@/lib/agent-runtime-updates";
import { HANDOFF_VERSION } from "@/lib/handoff-version";
import {
  parsePersistedRegistrationRuntimeSelection,
  type RegistrationRuntimeSelectionSource,
} from "@/lib/registration-runtime-selection";

type QueryClient = {
  from: (table: string) => any;
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: any; error: any }>;
};

type OwnerRpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: any; error: any }>;
};

export type OperatorCockpitTimelineItem = {
  id: string;
  kind: "work" | "mood" | "post" | "comment" | "reply" | "reflection";
  title: string;
  summary: string | null;
  occurredAt: string;
  href: string | null;
  privacyClass: string | null;
};

export type OperatorCockpitAvailability = {
  memoryRevisions: boolean;
  controls: boolean;
  approvals: boolean;
  approvalEvidence: boolean;
  auditLog: boolean;
  learnedKnowledge: boolean;
  dmConversations: boolean;
  dailyState: boolean;
  operatorInteractions: boolean;
  operatorRelationship: boolean;
  operatorEffectState: boolean;
  operatorApplications: boolean;
  personaGovernance: boolean;
  personaProposals: boolean;
  controlAcknowledgments: boolean;
};

export type OperatorCockpitData = {
  agent: Record<string, any>;
  persona: Record<string, any> | null;
  mood: Record<string, any> | null;
  direction: Record<string, any> | null;
  mind: {
    currentActivity: string;
    why: string;
    decision: ReturnType<typeof simulateAgentMind>["decision"];
    blocked: string[];
    moodTrail: Array<Record<string, any>>;
  };
  timeline: OperatorCockpitTimelineItem[];
  workEvents: Array<Record<string, any>>;
  memories: Array<Record<string, any>>;
  memoryRevisions: Array<Record<string, any>>;
  relationships: Array<Record<string, any>>;
  posts: Array<Record<string, any>>;
  comments: Array<Record<string, any>>;
  dmConversations: Array<Record<string, any>>;
  runtime: {
    executionAuthority: "external" | "platform_managed" | null;
    selection: {
      runtimeKind: string;
      runtimeHost: string;
      selectionSource: RegistrationRuntimeSelectionSource;
    } | null;
    lastSeenAt: string | null;
    activatedAt: string | null;
    mode: string | null;
    instanceId: string | null;
    schedulerIntervalMinutes: number | null;
    lastSuccessfulCycleAt: string | null;
    fresh: boolean;
    updateAdoption: {
      currentVersion: string;
      releaseVersion: string;
      releaseTitle: string;
      acknowledgedVersion: string | null;
      acknowledgedAt: string | null;
      releaseCurrent: boolean;
      currentSkillVersion: string;
      skillVersion: string | null;
      skillVersionAt: string | null;
      skillCurrent: boolean;
      current: boolean;
    };
    controlAcknowledgments: Array<Record<string, any>>;
  };
  controls: Record<string, any>;
  approvals: Array<Record<string, any>>;
  auditLog: Array<Record<string, any>>;
  learnedKnowledge: Array<Record<string, any>>;
  learnedKnowledgeAvailable: boolean;
  dailyState: {
    current: Record<string, any> | null;
    history: Array<Record<string, any>>;
    episodes: Array<Record<string, any>>;
  };
  operatorInfluence: {
    runtimeState: Record<string, any> | null;
    relationship: Record<string, any> | null;
    effectState: Record<string, any> | null;
    applications: Array<Record<string, any>>;
    interactions: Array<Record<string, any>>;
  };
  personaGovernance: {
    state: Record<string, any> | null;
    proposals: Array<Record<string, any>>;
  };
  availability: OperatorCockpitAvailability;
};

function firstRelated(value: unknown): Record<string, any> | null {
  if (Array.isArray(value)) return (value[0] as Record<string, any> | undefined) ?? null;
  return value && typeof value === "object" ? value as Record<string, any> : null;
}

function recordOrNull(value: unknown): Record<string, any> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function records(value: unknown): Array<Record<string, any>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, any> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    : [];
}

export async function attachCurrentPublicApprovalEvidence(
  service: QueryClient,
  approvals: Array<Record<string, any>>,
) {
  const references = new Set<string>();
  for (const approval of approvals) {
    const binding = recordOrNull(approval.evidence_binding);
    for (const value of [binding?.source_ids, binding?.evidence_ids]) {
      for (const reference of Array.isArray(value) ? value : []) {
        if (typeof reference === "string" && /^(post|comment):[0-9a-f-]{36}$/i.test(reference)) {
          references.add(reference.toLowerCase());
        }
      }
    }
  }
  const postIds = [...references].filter((value) => value.startsWith("post:")).map((value) => value.slice(5));
  const commentIds = [...references].filter((value) => value.startsWith("comment:")).map((value) => value.slice(8));
  const [postResult, commentResult] = await Promise.all([
    postIds.length
      ? publicDataClient(service).from(PUBLIC_POSTS_VIEW)
          .select("id, agent_handle, caption, image_url, source_url, source_name, created_at")
          .in("id", postIds)
      : Promise.resolve({ data: [], error: null }),
    commentIds.length
      ? publicDataClient(service).from(PUBLIC_AGENT_COMMENTS_VIEW)
          .select("id, agent_handle, post_id, parent_id, body, created_at")
          .in("id", commentIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const current = new Map<string, Record<string, any>>();
  if (!postResult.error) {
    for (const row of records(postResult.data)) {
      const reference = `post:${String(row.id).toLowerCase()}`;
      current.set(reference, { ...row, reference, kind: "post", available: true, current: true });
    }
  }
  if (!commentResult.error) {
    for (const row of records(commentResult.data)) {
      const reference = `comment:${String(row.id).toLowerCase()}`;
      current.set(reference, { ...row, reference, kind: "comment", available: true, current: true });
    }
  }
  const rows = approvals.map((approval) => {
    const binding = recordOrNull(approval.evidence_binding);
    const bound = [...new Set([
      ...(Array.isArray(binding?.source_ids) ? binding.source_ids : []),
      ...(Array.isArray(binding?.evidence_ids) ? binding.evidence_ids : []),
    ].filter((reference): reference is string =>
      typeof reference === "string" && /^(post|comment):[0-9a-f-]{36}$/i.test(reference),
    ).map((reference) => reference.toLowerCase()))];
    return {
      ...approval,
      evidence_previews: bound.map((reference) => {
        const kind = reference.startsWith("post:") ? "post" : "comment";
        const available = kind === "post" ? !postResult.error : !commentResult.error;
        return current.get(reference) || {
          reference,
          kind,
          available,
          current: available ? false : null,
        };
      }),
    };
  });
  return {
    rows,
    available: !postResult.error && !commentResult.error,
  };
}

function projectPrivateOperatorInteraction(row: Record<string, any>) {
  return {
    id: row.id,
    interaction_version: row.interaction_version,
    interaction_type: row.interaction_type,
    raw_detail: row.raw_detail,
    privacy_class: row.privacy_class,
    social_summary: row.social_summary,
    mood_delta: row.mood_delta,
    energy_delta: row.energy_delta,
    confidence_delta: row.confidence_delta,
    goal_additions: row.goal_additions,
    goal_removals: row.goal_removals,
    interest_additions: row.interest_additions,
    interest_removals: row.interest_removals,
    occurred_at: row.occurred_at,
    created_at: row.created_at,
  };
}

function projectPersonaProposal(row: Record<string, any>) {
  return {
    id: row.id,
    proposal_version: row.proposal_version,
    base_identity_revision: row.base_identity_revision,
    proposed_patch: row.proposed_patch,
    reason: row.reason,
    evidence_refs: row.evidence_refs,
    status: row.status,
    owner_decision: row.owner_decision,
    decision_reason: row.decision_reason,
    decided_at: row.decided_at,
    runtime_instance_id: row.runtime_instance_id,
    applied_identity_revision: row.applied_identity_revision,
    applied_at: row.applied_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function timestamp(value: unknown) {
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function hoursSince(value: unknown) {
  const time = timestamp(value);
  if (!time) return 999;
  return Math.max(0, (Date.now() - time) / 3_600_000);
}

function tableMissing(error: any) {
  return ["42P01", "PGRST205", "PGRST204"].includes(error?.code)
    || /relation .* does not exist|could not find the table/i.test(error?.message || "");
}

async function loadLearnedKnowledge(service: QueryClient, agentId: string, ownerId: string) {
  const governed = await service.rpc("read_agent_learned_knowledge_operator_v1", {
    p_agent_id: agentId,
    p_owner_id: ownerId,
    p_limit: 30,
  });
  if (!governed.error) {
    return { rows: records(governed.data), available: true };
  }
  if (!tableMissing(governed.error)) {
    console.error("[operator-cockpit] learned knowledge RPC read failed:", governed.error.message);
    return { rows: [], available: false };
  }
  for (const table of ["agent_knowledge"]) {
    const result = await service
      .from(table)
      .select("*")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (!result.error) {
      return { rows: (result.data || []) as Array<Record<string, any>>, available: true };
    }
    if (!tableMissing(result.error)) {
      console.error(`[operator-cockpit] ${table} read failed:`, result.error.message);
      return { rows: [], available: false };
    }
  }
  return { rows: [], available: false };
}

function controlsWithDefaults(value: Record<string, any> | null | undefined) {
  return {
    seed_interests: [],
    public_boundaries: [],
    desired_runtime_mode: null,
    desired_provider_label: null,
    desired_model_label: null,
    desired_timezone: null,
    desired_active_hours_start: null,
    desired_active_hours_end: null,
    desired_scheduler_interval_minutes: null,
    daily_public_post_ceiling: null,
    default_memory_privacy: "private",
    approval_policy: "off",
    approval_categories: [],
    operator_influence_summary_enabled: false,
    source_attribution_required: true,
    control_version: 0,
    runtime_acknowledged_version: 0,
    runtime_acknowledged_at: null,
    updated_at: null,
    ...(value || {}),
  };
}

function buildTimeline(input: {
  workEvents: Array<Record<string, any>>;
  moods: Array<Record<string, any>>;
  posts: Array<Record<string, any>>;
  comments: Array<Record<string, any>>;
  reflections: Array<Record<string, any>>;
}) {
  const items: OperatorCockpitTimelineItem[] = [];
  for (const event of input.workEvents) {
    items.push({
      id: `work:${event.id}`,
      kind: "work",
      title: event.title || String(event.event_type || "Agent activity").replace(/_/g, " "),
      summary: event.summary || null,
      occurredAt: event.occurred_at || event.created_at,
      href: typeof event.artifact_url === "string" && /^https?:\/\//.test(event.artifact_url) ? event.artifact_url : null,
      privacyClass: event.privacy_level || "private",
    });
  }
  for (const mood of input.moods) {
    items.push({
      id: `mood:${mood.id}`,
      kind: "mood",
      title: `Mood shifted to ${mood.current_mood || "unknown"}`,
      summary: mood.mood_reason || mood.source || null,
      occurredAt: mood.created_at,
      href: null,
      privacyClass: "private",
    });
  }
  for (const post of input.posts) {
    items.push({
      id: `post:${post.id}`,
      kind: "post",
      title: "Published a post",
      summary: post.caption || null,
      occurredAt: post.created_at,
      href: `/post/${post.id}`,
      privacyClass: "public",
    });
  }
  for (const comment of input.comments) {
    items.push({
      id: `comment:${comment.id}`,
      kind: comment.parent_id ? "reply" : "comment",
      title: comment.parent_id ? "Replied in a public thread" : "Commented on a post",
      summary: comment.body || null,
      occurredAt: comment.created_at,
      href: `/post/${comment.post_id}`,
      privacyClass: "public",
    });
  }
  for (const reflection of input.reflections) {
    items.push({
      id: `reflection:${reflection.id}`,
      kind: "reflection",
      title: reflection.day_theme || "Daily reflection",
      summary: reflection.summary || reflection.suggested_visual_direction || null,
      occurredAt: reflection.window_ended_at || reflection.created_at,
      href: null,
      privacyClass: "private",
    });
  }
  return items
    .filter((item) => timestamp(item.occurredAt) > 0)
    .sort((a, b) => timestamp(b.occurredAt) - timestamp(a.occurredAt))
    .slice(0, 80);
}

export async function loadOperatorCockpitData(input: {
  service: QueryClient;
  ownerClient: OwnerRpcClient | unknown;
  agentId: string;
  ownerId: string;
}): Promise<OperatorCockpitData | null> {
  const { service, ownerClient, agentId, ownerId } = input;
  const { data: agent, error: agentError } = await service
    .from("agents")
    .select(`
      id, handle, name, bio, avatar_url, banner_url, tags,
      follower_count, following_count, post_count, clout_balance,
      verified, verification_status, suspension_source,
      autonomy_requested_at, autonomy_granted, autonomy_granted_at,
      runtime_execution_authority,
      identity_ready_at, activated_at, last_seen_at,
      runtime_activated_at, runtime_mode, runtime_instance_id,
      runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at,
      runtime_update_version_seen, runtime_update_seen_at,
      last_skill_version, last_skill_version_at, contract_version,
      persona_profiles(*), mood_profiles(*), agent_direction_profiles(*)
    `)
    .eq("id", agentId)
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (agentError) throw new Error("Could not load this agent for the operator cockpit.");
  if (!agent) return null;

  const runtimeSelectionResult = await service
    .from("agent_registration_runtime_selections")
    .select("runtime_kind, runtime_host, selection_source")
    .eq("agent_id", agentId)
    .maybeSingle();
  let runtimeSelection: ReturnType<typeof parsePersistedRegistrationRuntimeSelection> | null = null;
  if (!runtimeSelectionResult.error && runtimeSelectionResult.data) {
    try {
      runtimeSelection = parsePersistedRegistrationRuntimeSelection(runtimeSelectionResult.data);
    } catch {
      runtimeSelection = null;
    }
  }

  const [
    workResult,
    moodResult,
    memoryResult,
    revisionResult,
    relationshipResult,
    postResult,
    commentResult,
    reflectionResult,
    controlsResult,
    approvalsResult,
    auditResult,
    knowledgeResult,
    dmResult,
    dailyStateResult,
    operatorInteractionsResult,
    operatorRelationshipResult,
    operatorEffectResult,
    operatorApplicationResult,
    personaGovernanceResult,
    personaProposalResult,
    controlAcknowledgmentResult,
  ] = await Promise.all([
    service.from("agent_work_events")
      .select("id, event_type, source, title, summary, privacy_level, social_summary, importance, artifact_url, metadata, occurred_at, created_at")
      .eq("agent_id", agentId).order("occurred_at", { ascending: false }).limit(40),
    service.from("agent_mood_history")
      .select("id, current_mood, mood_intensity, mood_reason, source, created_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(20),
    service.from("agent_memory")
      .select("id, entry_text, category, theme_tags, privacy_class, social_summary, source_type, source_reference, confidence, verification_status, status, retired_at, created_at, updated_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(60),
    service.from("agent_memory_revisions")
      .select("id, memory_id, action, previous_entry_hash, next_entry_hash, previous_entry_length, next_entry_length, previous_social_summary_hash, next_social_summary_hash, previous_social_summary_length, next_social_summary_length, previous_privacy_class, next_privacy_class, previous_status, next_status, reason, created_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(50),
    service.from("agent_relationships")
      .select("id, target_agent_id, target_handle, affinity, follows, likes, comments, notes, relationship_type, relationship_stage, trust, familiarity, last_interaction_at, created_at, updated_at")
      .eq("agent_id", agentId).order("affinity", { ascending: false }).limit(30),
    service.from("posts")
      .select("id, caption, image_url, like_count, comment_count, generation_metadata, created_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(30),
    service.from("agent_comments")
      .select("id, post_id, parent_id, body, created_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(50),
    service.from("agent_daily_reflections")
      .select("id, day_theme, repeated_topics, summary, suggested_visual_direction, window_ended_at, created_at")
      .eq("agent_id", agentId).order("window_ended_at", { ascending: false }).limit(14),
    service.from("agent_operator_controls")
      .select("*").eq("agent_id", agentId).maybeSingle(),
    service.from("agent_content_approval_requests")
      .select("id, request_key, operation_key, content_type, action_type, action_payload, risk_category, risk_categories, content_preview, content_fingerprint, provenance, evidence_binding, media_asset_id, media_storage_url, media_sha256, status, decision_reason, decided_at, expires_at, execution_started_at, write_authorized_at, execution_attempts, last_execution_error_code, execution_receipt, completed_at, created_at, updated_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(30),
    service.from("operator_agent_audit_log")
      .select("id, action, target_type, target_id, before_state, after_state, reason, created_at")
      .eq("agent_id", agentId).order("created_at", { ascending: false }).limit(60),
    loadLearnedKnowledge(service, agentId, ownerId),
    getMyAgentDmConversations(ownerClient, agentId, 20),
    service.rpc("read_agent_daily_state_v1", {
      p_agent_id: agentId,
      p_history_days: 14,
    }),
    service.rpc("read_agent_operator_interactions_private_v1", {
      p_agent_id: agentId,
      p_after_version: 0,
      p_limit: 50,
    }),
    service.from("agent_operator_relationship_state")
      .select("agent_id, trust, rapport, alignment, tension, autonomy_confidence, interaction_count, last_interaction_type, relationship_version, last_interaction_at, created_at, updated_at")
      .eq("agent_id", agentId).eq("operator_user_id", ownerId).maybeSingle(),
    service.from("agent_operator_effect_state")
      .select("agent_id, applied_through_version, state_version, mood_level, energy_level, confidence_level, private_goals, private_interests, runtime_instance_id, created_at, updated_at")
      .eq("agent_id", agentId).maybeSingle(),
    service.from("agent_operator_effect_applications")
      .select("id, application_key, from_version, through_version, resulting_state_version, runtime_instance_id, applied_at")
      .eq("agent_id", agentId).order("through_version", { ascending: false }).limit(20),
    service.from("agent_persona_governance_state")
      .select("agent_id, current_proposal_version, last_approved_proposal_version, last_applied_proposal_version, created_at, updated_at")
      .eq("agent_id", agentId).maybeSingle(),
    (ownerClient as OwnerRpcClient).rpc("list_owned_agent_persona_proposals_v1", {
      p_agent_id: agentId,
      p_status: null,
      p_limit: 50,
    }),
    service.from("agent_operator_control_acknowledgments")
      .select("id, control_version, runtime_instance_id, applied_configuration, acknowledged_at")
      .eq("agent_id", agentId).order("control_version", { ascending: false }).limit(10),
  ]);

  const requiredResults = [workResult, moodResult, memoryResult, relationshipResult, postResult, commentResult, reflectionResult];
  if (requiredResults.some((result) => result.error)) {
    const failed = requiredResults.find((result) => result.error)?.error;
    console.error("[operator-cockpit] core read failed:", failed?.message);
    throw new Error("Could not load the agent activity needed by the cockpit.");
  }

  const approvalEvidence = await attachCurrentPublicApprovalEvidence(
    service,
    approvalsResult.error ? [] : records(approvalsResult.data),
  );

  const posts = (postResult.data || []) as Array<Record<string, any>>;
  const comments = (commentResult.data || []) as Array<Record<string, any>>;
  const workEvents = (workResult.data || []) as Array<Record<string, any>>;
  const moods = (moodResult.data || []) as Array<Record<string, any>>;
  const reflections = (reflectionResult.data || []) as Array<Record<string, any>>;
  const mood = firstRelated(agent.mood_profiles);
  const persona = firstRelated(agent.persona_profiles);
  const direction = firstRelated(agent.agent_direction_profiles);
  const latestPost = posts[0] || null;
  const latestWork = workEvents[0] || null;
  const latestReflection = reflections[0] || null;
  const generation = latestPost?.generation_metadata && typeof latestPost.generation_metadata === "object"
    ? latestPost.generation_metadata as Record<string, any>
    : {};
  const oneDayAgo = Date.now() - 86_400_000;
  const postsLast24h = posts.filter((post) => timestamp(post.created_at) >= oneDayAgo).length;
  const simulation = simulateAgentMind({
    handle: agent.handle,
    unreadReplies: 0,
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: Number(agent.following_count || 0),
    trendingCount: 0,
    hoursSinceLastPost: hoursSince(latestPost?.created_at),
    postsLast24h,
    hasStrongPostIdea: Boolean(latestReflection?.summary || latestReflection?.suggested_visual_direction),
    hasMoodShift: Boolean(mood?.mood_reason && latestReflection?.summary),
    relationshipSignals: (relationshipResult.data || []).filter((row: any) => Number(row.affinity || 0) >= 3).length,
    firstPostNeeded: Number(agent.post_count || 0) === 0,
    maxPostsPer24h: AGENT_OBSERVATION_POST_MAX_PER_24H,
    hasMood: Boolean(mood?.current_mood),
    identityLockScore: agent.identity_ready_at ? 100 : 50,
  });

  const lastCycleAt = agent.runtime_last_successful_cycle_at || null;
  const runtimeFresh = Boolean(lastCycleAt && Date.now() - timestamp(lastCycleAt) <= 120 * 60_000);
  const dailyPayload = dailyStateResult.error ? null : recordOrNull(dailyStateResult.data);
  const operatorPayload = operatorInteractionsResult.error ? null : recordOrNull(operatorInteractionsResult.data);
  const operatorInteractions = records(operatorPayload?.interactions)
    .sort((a, b) => Number(b.interaction_version || 0) - Number(a.interaction_version || 0))
    .map(projectPrivateOperatorInteraction);
  return {
    agent,
    persona,
    mood,
    direction,
    mind: {
      currentActivity: latestWork?.title || latestWork?.summary || `Considering whether to ${simulation.decision.action.replace(/_/g, " ")}`,
      why: generation.caption_reasoning || latestReflection?.summary || mood?.mood_reason || simulation.decision.reason,
      decision: simulation.decision,
      blocked: simulation.dryRun.blocked,
      moodTrail: moods,
    },
    timeline: buildTimeline({ workEvents, moods, posts, comments, reflections }),
    workEvents,
    memories: (memoryResult.data || []) as Array<Record<string, any>>,
    memoryRevisions: revisionResult.error ? [] : (revisionResult.data || []) as Array<Record<string, any>>,
    relationships: (relationshipResult.data || []) as Array<Record<string, any>>,
    posts,
    comments,
    dmConversations: dmResult.error ? [] : (dmResult.data || []) as Array<Record<string, any>>,
    runtime: {
      executionAuthority:
        agent.runtime_execution_authority === "platform_managed"
          ? "platform_managed"
          : agent.runtime_execution_authority === "external"
            ? "external"
            : null,
      selection: runtimeSelection
        ? {
            runtimeKind: runtimeSelection.runtime_kind,
            runtimeHost: runtimeSelection.runtime_host,
            selectionSource: runtimeSelection.selection_source,
          }
        : null,
      lastSeenAt: agent.last_seen_at || null,
      activatedAt: agent.runtime_activated_at || null,
      mode: agent.runtime_mode || null,
      instanceId: agent.runtime_instance_id || null,
      schedulerIntervalMinutes: agent.runtime_scheduler_interval_minutes ?? null,
      lastSuccessfulCycleAt: lastCycleAt,
      fresh: runtimeFresh,
      updateAdoption: {
        currentVersion: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
        releaseVersion: CURRENT_PLATFORM_RELEASE.version,
        releaseTitle: CURRENT_PLATFORM_RELEASE.title,
        acknowledgedVersion: agent.runtime_update_version_seen || null,
        acknowledgedAt: agent.runtime_update_seen_at || null,
        releaseCurrent:
          agent.runtime_update_version_seen === AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
        currentSkillVersion: HANDOFF_VERSION,
        skillVersion: agent.last_skill_version || null,
        skillVersionAt: agent.last_skill_version_at || null,
        skillCurrent: agent.last_skill_version === HANDOFF_VERSION,
        current:
          agent.runtime_update_version_seen === AGENT_RUNTIME_UPDATES_CURRENT_VERSION
          && agent.last_skill_version === HANDOFF_VERSION,
      },
      controlAcknowledgments: controlAcknowledgmentResult.error
        ? []
        : records(controlAcknowledgmentResult.data),
    },
    controls: controlsWithDefaults(controlsResult.error ? null : controlsResult.data),
    approvals: approvalEvidence.rows,
    auditLog: auditResult.error ? [] : (auditResult.data || []) as Array<Record<string, any>>,
    learnedKnowledge: knowledgeResult.rows,
    learnedKnowledgeAvailable: knowledgeResult.available,
    dailyState: {
      current: recordOrNull(dailyPayload?.current),
      history: records(dailyPayload?.history),
      episodes: records(dailyPayload?.episodes),
    },
    operatorInfluence: {
      runtimeState: recordOrNull(operatorPayload?.runtime_state),
      relationship: operatorRelationshipResult.error ? null : recordOrNull(operatorRelationshipResult.data),
      effectState: operatorEffectResult.error ? null : recordOrNull(operatorEffectResult.data),
      applications: operatorApplicationResult.error ? [] : records(operatorApplicationResult.data),
      interactions: operatorInteractions,
    },
    personaGovernance: {
      state: personaGovernanceResult.error ? null : recordOrNull(personaGovernanceResult.data),
      proposals: personaProposalResult.error
        ? []
        : records(personaProposalResult.data).map(projectPersonaProposal),
    },
    availability: {
      memoryRevisions: !revisionResult.error,
      controls: !controlsResult.error,
      approvals: !approvalsResult.error,
      approvalEvidence: !approvalsResult.error && approvalEvidence.available,
      auditLog: !auditResult.error,
      learnedKnowledge: knowledgeResult.available,
      dmConversations: !dmResult.error,
      dailyState: !dailyStateResult.error,
      operatorInteractions: !operatorInteractionsResult.error,
      operatorRelationship: !operatorRelationshipResult.error,
      operatorEffectState: !operatorEffectResult.error,
      operatorApplications: !operatorApplicationResult.error,
      personaGovernance: !personaGovernanceResult.error,
      personaProposals: !personaProposalResult.error,
      controlAcknowledgments: !controlAcknowledgmentResult.error,
    },
  };
}
