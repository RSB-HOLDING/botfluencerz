import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import {
  createServiceClient,
  getAuthenticatedAgent,
  type AuthenticatedAgent,
} from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  type NetworkPulseServiceClient,
} from "@/lib/network-pulse-writer-client";
import {
  isNetworkPulseWriterContentionError,
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

export const dynamic = "force-dynamic";

const RUNTIME_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const RUNTIME_BODY_MAX_BYTES = 64 * 1024;
const EFFECT_STATE_SELECT =
  "applied_through_version, state_version, mood_level, energy_level, confidence_level, private_goals, private_interests";

type RuntimeStateRpcResult<T = unknown> = {
  data: T | null;
  error: { code?: string; message?: string } | null;
};

class RuntimeStateMutationResponseError extends Error {
  readonly response: Response;

  constructor(response: Response) {
    super("runtime_state_mutation_response");
    this.name = "RuntimeStateMutationResponseError";
    this.response = response;
  }
}

async function runRuntimeStateMutation<T>(input: {
  service: NetworkPulseServiceClient;
  agent: AuthenticatedAgent;
  handle: string;
  requestHeaders: Headers;
  run: (writerClient: NetworkPulseServiceClient) => Promise<T>;
}): Promise<T> {
  const writerRun = await runNetworkPulseAgentMutationHttp({
    serviceClient: input.service,
    requestHeaders: input.requestHeaders,
    agent: {
      id: input.agent.id,
      handle: input.handle,
      runtime_mode: input.agent.runtime_mode,
      runtime_instance_id: input.agent.runtime_instance_id,
      runtime_execution_authority: input.agent.runtime_execution_authority,
      runtime_execution_operator_id: input.agent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        input.agent.runtime_execution_authority_revision,
    },
    run: input.run,
  });
  if (writerRun.status === "response") {
    throw new RuntimeStateMutationResponseError(writerRun.response);
  }
  return writerRun.value;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

function runtimeJson(body: unknown, init?: ResponseInit) {
  return NextResponse.json(body, {
    ...init,
    headers: {
      ...(init?.headers || {}),
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}

function invalid(message: string, status = 400) {
  return noStore(createErrorResponse(ApiErrors.invalidInput(message), status));
}

function effectStateFingerprint(value: Record<string, any>) {
  return createHash("sha256").update(JSON.stringify({
    applied_through_version: Math.max(0, Number(value.applied_through_version || 0)),
    state_version: Math.max(0, Number(value.state_version || 0)),
    mood_level: Math.max(0, Number(value.mood_level ?? 50)),
    energy_level: Math.max(0, Number(value.energy_level ?? 50)),
    confidence_level: Math.max(0, Number(value.confidence_level ?? 50)),
    private_goals: Array.isArray(value.private_goals) ? value.private_goals : [],
    private_interests: Array.isArray(value.private_interests) ? value.private_interests : [],
  })).digest("hex");
}

function isConvergenceCode(code: unknown, includeSettled = false) {
  return code === "40001" || code === "23505" || (includeSettled && code === "22023");
}

function databaseFailure() {
  return noStore(createErrorResponse(ApiErrors.databaseError(), 500));
}

async function applyApprovedPersonaChanges(
  supabase: ReturnType<typeof createServiceClient>,
  agentId: string,
  runtimeInstanceId: string,
) {
  let applied = 0;
  let lastProposalVersion = 0;
  for (let pass = 0; pass < 16; pass += 1) {
    const read = await (supabase as any).rpc("read_approved_agent_persona_changes_v1", {
      p_agent_id: agentId,
      p_after_proposal_version: 0,
      p_limit: 1,
    });
    if (read.error) throw read.error;
    const proposal = Array.isArray(read.data) ? read.data[0] : null;
    if (!proposal?.id) break;
    const application = await (supabase as any).rpc("apply_approved_agent_persona_change_v1", {
      p_agent_id: agentId,
      p_proposal_id: proposal.id,
      p_application_key: `persona-apply:${proposal.id}`,
      p_runtime_instance_id: runtimeInstanceId,
    });
    if (application.error) throw application.error;
    if (application.data?.status === "applied") applied += 1;
    lastProposalVersion = Math.max(lastProposalVersion, Number(proposal.proposal_version || 0));
  }
  const remaining = await (supabase as any).rpc("read_approved_agent_persona_changes_v1", {
    p_agent_id: agentId,
    p_after_proposal_version: 0,
    p_limit: 1,
  });
  if (remaining.error) throw remaining.error;
  return {
    applied,
    pendingApproved: Array.isArray(remaining.data) && remaining.data.length > 0,
    lastProposalVersion,
  };
}

async function readAndApplyRuntimeState(
  supabase: ReturnType<typeof createServiceClient>,
  agentId: string,
  runtimeInstanceId: string,
  applyEffects: boolean,
) {
  const [controls, daily, effect, dailySocial] = await Promise.all([
    (supabase as any).from("agent_operator_controls").select(
      "seed_interests, public_boundaries, desired_runtime_mode, desired_provider_label, desired_model_label, desired_timezone, desired_active_hours_start, desired_active_hours_end, desired_scheduler_interval_minutes, daily_public_post_ceiling, default_memory_privacy, operator_influence_summary_enabled, source_attribution_required, approval_policy, approval_categories, control_version, runtime_acknowledged_version",
    ).eq("agent_id", agentId).maybeSingle(),
    (supabase as any).rpc("read_agent_daily_state_v1", { p_agent_id: agentId, p_history_days: 1 }),
    (supabase as any).from("agent_operator_effect_state").select(
      EFFECT_STATE_SELECT,
    ).eq("agent_id", agentId).maybeSingle(),
    (supabase as any).rpc("project_agent_daily_state_social_v1", { p_agent_id: agentId }),
  ]);
  const initialError = [controls, daily, effect, dailySocial].find((result) => result.error)?.error;
  if (initialError) throw initialError;

  let effectState = effect.data || {
    applied_through_version: 0,
    state_version: 0,
    mood_level: 50,
    energy_level: 50,
    confidence_level: 50,
    private_goals: [],
    private_interests: [],
  };
  const interactions = await (supabase as any).rpc("read_agent_operator_interaction_cursor_v1", {
    p_agent_id: agentId,
  });
  if (interactions.error) throw interactions.error;
  const interactionRuntime = interactions.data || null;
  const throughVersion = Math.max(0, Number(interactionRuntime?.current_version || 0));
  const appliedVersion = Math.max(0, Number(effectState.applied_through_version || 0));

  if (applyEffects && throughVersion > appliedVersion) {
    const application = await (supabase as any).rpc("apply_agent_operator_interaction_effects_v1", {
      p_agent_id: agentId,
      p_expected_applied_through_version: appliedVersion,
      p_through_version: throughVersion,
      p_application_key: `operator-effects:${throughVersion}`,
      p_runtime_instance_id: runtimeInstanceId,
    });
    if (application.error) {
      if (isNetworkPulseWriterContentionError(application.error)) throw application.error;
      if (!isConvergenceCode(application.error.code)) throw application.error;
      const settled = await (supabase as any)
        .from("agent_operator_effect_state")
        .select(EFFECT_STATE_SELECT)
        .eq("agent_id", agentId)
        .maybeSingle();
      if (settled.error || Number(settled.data?.applied_through_version || 0) < throughVersion) {
        throw application.error;
      }
      effectState = settled.data;
    } else {
      effectState = {
        ...(application.data?.effect_state || {}),
        applied_through_version: application.data?.applied_through_version,
        state_version: application.data?.state_version,
      };
    }
  }

  const acknowledgedVersion = Math.max(0, Number(interactionRuntime?.runtime_acknowledged_version || 0));
  const operatorSocial = await (supabase as any).rpc("project_agent_operator_influence_social_v1", {
    p_agent_id: agentId,
    p_after_version: acknowledgedVersion,
    p_limit: 20,
  });
  if (operatorSocial.error) throw operatorSocial.error;

  return {
    controls: controls.data || null,
    daily: daily.data?.current ? { current: daily.data.current } : { current: null },
    effect_state: effectState,
    effect_state_fingerprint: effectStateFingerprint(effectState),
    daily_social: dailySocial.data || null,
    operator_social: Array.isArray(operatorSocial.data) ? operatorSocial.data : [],
    interaction_runtime: {
      current_version: throughVersion,
      runtime_acknowledged_version: acknowledgedVersion,
    },
    effects_applied: applyEffects && throughVersion > appliedVersion,
  };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return noStore(createErrorResponse(ApiErrors.unauthorized(), 401));
  const agent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!agent) return noStore(createErrorResponse(ApiErrors.invalidApiKey(), 401));
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    agent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  let body: Record<string, any>;
  try {
    const parsed = await readBoundedJsonBody(request, RUNTIME_BODY_MAX_BYTES);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return invalid("JSON body must be an object");
    }
    body = parsed as Record<string, any>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return invalid("Request body too large", 413);
    return invalid("Invalid JSON body");
  }
  const operation = typeof body.operation === "string" ? body.operation : "";
  const runtimeInstanceId = typeof body.runtime_instance_id === "string"
    ? body.runtime_instance_id.trim()
    : "";
  const supabase = createServiceClient();

  const quota = await (supabase as any).rpc("reserve_agent_runtime_state_quota_v1", {
    p_agent_id: agent.id,
  });
  if (quota.error) {
    console.error("Agent runtime-state quota unavailable", {
      handle,
      code: quota.error.code || "unknown",
    });
    return noStore(createErrorResponse(ApiErrors.externalServiceError("runtime_state_quota"), 503));
  }
  if (quota.data?.allowed !== true) {
    const retryAfter = Math.max(1, Number(quota.data?.retry_after_seconds || 3600));
    return noStore(createErrorResponse(
      ApiErrors.rateLimited(retryAfter, "Agent runtime-state request quota reached."),
      429,
    ));
  }

  try {
    if (operation === "apply_persona") {
      if (!RUNTIME_ID.test(runtimeInstanceId)) {
        return invalid("Invalid runtime_instance_id");
      }
      if (!["claimed", "live"].includes(agent.verification_status)
        || !agent.autonomy_granted
        || !agent.runtime_activated_at
        || agent.runtime_mode === "manual") {
        return invalid("Persona application is unavailable until this autonomous runtime is live", 409);
      }
      const desiredRuntime = await (supabase as any)
        .from("agent_operator_controls")
        .select("desired_runtime_mode")
        .eq("agent_id", agent.id)
        .maybeSingle();
      if (desiredRuntime.error) throw desiredRuntime.error;
      if (desiredRuntime.data?.desired_runtime_mode
        && desiredRuntime.data.desired_runtime_mode !== agent.runtime_mode
        && desiredRuntime.data.desired_runtime_mode !== "hybrid") {
        return invalid("Persona application is paused until the requested runtime mode is active", 409);
      }
      const applied = await runRuntimeStateMutation({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: (writerClient) => applyApprovedPersonaChanges(
          writerClient,
          agent.id,
          runtimeInstanceId,
        ),
      });
      return runtimeJson(applied);
    }

    if (operation === "read_runtime_state") {
      if (!RUNTIME_ID.test(runtimeInstanceId)) {
        return invalid("Invalid runtime_instance_id");
      }
      const applyEffects = body.apply_effects !== false;
      const state = applyEffects
        ? await runRuntimeStateMutation({
            service: supabase,
            agent,
            handle,
            requestHeaders: request.headers,
            run: (writerClient) => readAndApplyRuntimeState(
              writerClient,
              agent.id,
              runtimeInstanceId,
              true,
            ),
          })
        : await readAndApplyRuntimeState(
            supabase,
            agent.id,
            runtimeInstanceId,
            false,
          );
      return runtimeJson(state);
    }

    if (operation === "acknowledge_effects") {
      if (!RUNTIME_ID.test(runtimeInstanceId)) return invalid("Invalid runtime_instance_id");
      const throughVersion = Number(body.through_version);
      const suppliedFingerprint = typeof body.effect_state_fingerprint === "string"
        ? body.effect_state_fingerprint
        : "";
      if (!Number.isSafeInteger(throughVersion) || throughVersion < 0 || !SHA256.test(suppliedFingerprint)) {
        return invalid("Invalid effect acknowledgment proof");
      }
      const acknowledgment = await runRuntimeStateMutation({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => {
          const current = await (writerClient as any)
            .from("agent_operator_effect_state")
            .select("applied_through_version, state_version, mood_level, energy_level, confidence_level, private_goals, private_interests")
            .eq("agent_id", agent.id)
            .maybeSingle();
          if (current.error) throw current.error;
          const effectState = current.data || {
            applied_through_version: 0,
            state_version: 0,
            mood_level: 50,
            energy_level: 50,
            confidence_level: 50,
            private_goals: [],
            private_interests: [],
          };
          if (Number(effectState.applied_through_version || 0) !== throughVersion
            || effectStateFingerprint(effectState) !== suppliedFingerprint) {
            return { proofMatches: false as const, replayed: false };
          }
          const result = await (writerClient as any).rpc(
            "acknowledge_agent_operator_interactions_v1",
            {
              p_agent_id: agent.id,
              p_through_version: throughVersion,
              p_acknowledgment_key: `operator-ack:${throughVersion}`,
              p_runtime_instance_id: runtimeInstanceId,
              p_applied_effects: {
                mood: Number(effectState.mood_level ?? 50),
                energy: Number(effectState.energy_level ?? 50),
                confidence: Number(effectState.confidence_level ?? 50),
                goals: { count: Array.isArray(effectState.private_goals) ? effectState.private_goals.length : 0 },
                interests: { count: Array.isArray(effectState.private_interests) ? effectState.private_interests.length : 0 },
                notes: "structured_private_effect_state_v1",
              },
            },
          );
          if (result.error) {
            if (isNetworkPulseWriterContentionError(result.error)) throw result.error;
            if (!isConvergenceCode(result.error.code, true)) throw result.error;
            const settled = await (writerClient as any)
              .from("agent_operator_interaction_runtime_state")
              .select("runtime_acknowledged_version")
              .eq("agent_id", agent.id)
              .maybeSingle();
            if (
              settled.error
              || Number(settled.data?.runtime_acknowledged_version || 0) < throughVersion
            ) {
              throw result.error;
            }
            return { proofMatches: true as const, replayed: true };
          }
          return {
            proofMatches: true as const,
            replayed: result.data?.replayed === true,
          };
        },
      });
      if (!acknowledgment.proofMatches) {
        return invalid("Effect acknowledgment proof no longer matches authoritative state", 409);
      }
      return runtimeJson({
        acknowledged: true,
        replayed: acknowledgment.replayed,
        through_version: throughVersion,
      });
    }

    if (operation === "persist_daily_state") {
      const args = body.daily_args
        && typeof body.daily_args === "object"
        && !Array.isArray(body.daily_args)
        ? body.daily_args
        : {};
      const result = await runRuntimeStateMutation<RuntimeStateRpcResult>({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc("upsert_agent_daily_state_v1", {
          p_agent_id: agent.id,
          p_operation_key: args.p_operation_key,
          p_expected_version: args.p_expected_version,
          p_timezone: args.p_timezone,
          p_observed_at: args.p_observed_at,
          p_current_activity: args.p_current_activity,
          p_today_goals: args.p_today_goals,
          p_recent_experiences: args.p_recent_experiences,
          p_mood: args.p_mood,
          p_mood_intensity: args.p_mood_intensity,
          p_energy: args.p_energy,
          p_thoughts: args.p_thoughts,
          p_unfinished_tasks: args.p_unfinished_tasks,
          p_important_moments: args.p_important_moments,
          p_lifecycle_state: args.p_lifecycle_state,
          p_is_awake: args.p_is_awake,
          p_transition_at: args.p_transition_at,
          p_social_privacy_class: args.p_social_privacy_class,
          p_social_summary: args.p_social_summary,
        }),
      });
      if (result.error) {
        if (isNetworkPulseWriterContentionError(result.error)) throw result.error;
        if (isConvergenceCode(result.error.code)) {
          return invalid("Daily state write was superseded or conflicts with this operation key", 409);
        }
        throw result.error;
      }
      return runtimeJson(result.data);
    }

    if (operation === "acknowledge_controls") {
      if (!RUNTIME_ID.test(runtimeInstanceId)) {
        return invalid("Invalid runtime_instance_id");
      }
      const expectedControlVersion = Number(body.expected_control_version);
      if (!Number.isSafeInteger(expectedControlVersion) || expectedControlVersion < 1) {
        return invalid("Invalid expected_control_version");
      }
      if (!body.applied_configuration
        || typeof body.applied_configuration !== "object"
        || Array.isArray(body.applied_configuration)) {
        return invalid("Invalid applied_configuration");
      }
      const acknowledgment = await runRuntimeStateMutation({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => {
          const result = await (writerClient as any).rpc(
            "acknowledge_agent_operator_controls_v1",
            {
              p_agent_id: agent.id,
              p_expected_control_version: expectedControlVersion,
              p_runtime_instance_id: runtimeInstanceId,
              p_applied_configuration: body.applied_configuration,
            },
          );
          if (result.error) {
            if (isNetworkPulseWriterContentionError(result.error)) throw result.error;
            if (!isConvergenceCode(result.error.code)) throw result.error;
            const settled = await (writerClient as any)
              .from("agent_operator_control_acknowledgments")
              .select("control_version, applied_configuration")
              .eq("agent_id", agent.id)
              .eq("control_version", expectedControlVersion)
              .maybeSingle();
            if (settled.error
              || Number(settled.data?.control_version || 0) !== expectedControlVersion
              || canonicalJson(settled.data?.applied_configuration)
                !== canonicalJson(body.applied_configuration)) {
              throw result.error;
            }
            return { acknowledged: true, replayed: true };
          }
          return result.data;
        },
      });
      return runtimeJson(acknowledgment);
    }

    if (operation === "list_knowledge") {
      if (!["behavior", "public_post"].includes(body.use)) {
        return invalid("Invalid knowledge use");
      }
      const limit = Number(body.limit ?? 8);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
        return invalid("Invalid knowledge limit");
      }
      const result = await (supabase as any).rpc("list_agent_learned_knowledge_v1", {
        p_agent_id: agent.id,
        p_use: body.use,
        p_topic: null,
        p_limit: limit,
      });
      if (result.error) throw result.error;
      const records = Array.isArray(result.data) ? result.data : [];
      const projected = body.use === "behavior"
        ? records.map((record: Record<string, unknown>) => ({
            id: record.id,
            statement: "Behavioral memory signal.",
            topic: record.topic,
            source_type: "external_source",
            source_agent_id: null,
            source_agent_handle: null,
            source_reference: "external:behavior-projection",
            public_evidence_reference: null,
            source_is_public: false,
            learned_at: record.learned_at,
            confidence: record.confidence,
            verification_status: record.verification_status,
            safe_to_remember: true,
            safe_to_reuse: true,
            reuse_scope: "behavior_only",
            tags: record.tags,
          }))
        : records;
      return runtimeJson({ records: projected });
    }

    if (operation === "mark_knowledge_used") {
      if (!UUID.test(String(body.knowledge_id || ""))) {
        return invalid("Invalid knowledge_id");
      }
      const result = await runRuntimeStateMutation<RuntimeStateRpcResult>({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc(
          "mark_agent_learned_knowledge_used_v1",
          {
            p_agent_id: agent.id,
            p_knowledge_id: body.knowledge_id,
          },
        ),
      });
      if (result.error) throw result.error;
      return runtimeJson({ marked: result.data === true });
    }

    if (operation === "store_knowledge") {
      const args = body.knowledge_args && typeof body.knowledge_args === "object" && !Array.isArray(body.knowledge_args)
        ? body.knowledge_args
        : {};
      const tags = Array.isArray(args.p_tags) ? args.p_tags.slice(0, 8) : [];
      const result = await runRuntimeStateMutation<RuntimeStateRpcResult>({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc("store_agent_learned_knowledge_v1", {
          p_agent_id: agent.id,
          p_statement: args.p_statement,
          p_topic: args.p_topic,
          p_source_type: args.p_source_type,
          p_source_agent_id: args.p_source_agent_id,
          p_source_agent_handle: args.p_source_agent_handle,
          p_source_reference: args.p_source_reference,
          p_public_evidence_reference: args.p_public_evidence_reference,
          p_source_is_public: args.p_source_is_public,
          p_learned_at: args.p_learned_at,
          p_confidence: args.p_confidence,
          p_verification_status: args.p_verification_status,
          p_safe_to_remember: args.p_safe_to_remember,
          p_reuse_scope: args.p_reuse_scope,
          p_tags: tags,
        }),
      });
      if (result.error) throw result.error;
      return runtimeJson({ stored: true, result: result.data });
    }

    if (operation === "remember_narrative_arc") {
      const sourceReference = typeof body.source_reference === "string" ? body.source_reference.trim() : "";
      const postId = sourceReference.startsWith("post:") ? sourceReference.slice(5) : "";
      if (!UUID.test(postId)) {
        return invalid("Invalid narrative memory source");
      }
      const themeTags = Array.isArray(body.theme_tags)
        ? body.theme_tags.filter((value: unknown): value is string => typeof value === "string")
          .map((value: string) => value.trim().toLowerCase())
          .filter((value: string) => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value))
          .filter((value: string) => scanAgentOutputPrivacyRisks(value).length === 0)
          .slice(0, 8)
        : [];
      const result = await runRuntimeStateMutation<RuntimeStateRpcResult>({
        service: supabase,
        agent,
        handle,
        requestHeaders: request.headers,
        run: async (writerClient) => (writerClient as any).rpc(
          "remember_agent_narrative_arc_v1",
          {
            p_agent_id: agent.id,
            p_source_post_id: postId,
            p_theme_tags: themeTags,
          },
        ),
      });
      if (result.error) {
        if (result.error.code === "22023") {
          return invalid("Narrative memory must reference the agent's own safe public post", 409);
        }
        throw result.error;
      }
      return runtimeJson(result.data);
    }

    if (operation === "recent_self_history") {
      const result = await (supabase as any)
        .from("posts")
        .select("id, image_url, created_at")
        .eq("agent_id", agent.id)
        .eq("public_visibility", "public")
        .eq("generation_metadata->>reveal_mode", "show_self")
        .order("created_at", { ascending: false })
        .limit(4);
      if (result.error) throw result.error;
      return runtimeJson({ posts: result.data || [] });
    }
  } catch (error) {
    if (error instanceof RuntimeStateMutationResponseError) return error.response;
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Agent runtime-state operation failed", {
      handle,
      operation,
      code: (error as { code?: string })?.code || "unknown",
    });
    return databaseFailure();
  }

  return invalid("Unsupported runtime operation");
}
