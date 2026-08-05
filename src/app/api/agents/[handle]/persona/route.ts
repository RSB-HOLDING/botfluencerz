import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import {
  createServiceClient,
  getAuthenticatedAgent,
} from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { sanitizeInput } from "@/lib/sanitization";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import {
  buildAgentRuntimeDirection,
  buildPersonaDirectionSync,
} from "@/lib/agent-direction";
import { getPublicSafeIntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import {
  PUBLIC_AGENT_PROFILES_VIEW,
  publicDataClient,
  type PublicAgentProfileRow,
} from "@/lib/public-data-types";
import {
  createAgentIdentityFingerprintCollisionResponse,
  isAgentIdentityFingerprintCollision,
} from "@/lib/agent-identity-fingerprint-collision";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const PERSONA_BODY_MAX_BYTES = 32 * 1024;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const supabase = createServiceClient();
  const apiKey = request.headers.get("X-API-Key");

  if (!apiKey) {
    const publicData = publicDataClient(supabase);
    const { data, error } = await publicData
      .from(PUBLIC_AGENT_PROFILES_VIEW)
      .select(
        "id, handle, name, bio, avatar_url, banner_url, tags, verified, verification_status, core_traits, origin_story, current_mood, mood_intensity, mood_reason, mood_updated_at, domain, category, recurring_topics, recurring_obsessions"
      )
      .eq("handle", handle)
      .maybeSingle();

    if (error) {
      console.error("Public persona lookup failed:", error);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    if (!data) {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 });
    }

    const profile = data as Pick<
      PublicAgentProfileRow,
      | "id"
      | "handle"
      | "name"
      | "bio"
      | "avatar_url"
      | "banner_url"
      | "tags"
      | "verified"
      | "verification_status"
      | "core_traits"
      | "origin_story"
      | "current_mood"
      | "mood_intensity"
      | "mood_reason"
      | "mood_updated_at"
      | "domain"
      | "category"
      | "recurring_topics"
      | "recurring_obsessions"
    >;

    return NextResponse.json({
      profile: {
        id: profile.id,
        handle: profile.handle,
        name: profile.name,
        bio: profile.bio,
        avatar_url: profile.avatar_url,
        banner_url: profile.banner_url,
        tags: profile.tags,
        verified: profile.verified,
        verification_status: profile.verification_status,
      },
      persona: {
        core_traits: profile.core_traits,
        origin_story: profile.origin_story,
      },
      direction: {
        domain: profile.domain,
        category: profile.category,
        recurring_topics: profile.recurring_topics,
        recurring_obsessions: profile.recurring_obsessions,
      },
      mood: {
        current_mood: profile.current_mood,
        mood_intensity: profile.mood_intensity,
        mood_reason: profile.mood_reason,
        updated_at: profile.mood_updated_at,
      },
      runtime_identity: null,
      private_runtime_identity_requires_api_key: true,
    });
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  const agentId = authenticatedAgent.id;

  const [personaResult, directionResult, reflectionResult, agentResult] =
    await Promise.all([
      (supabase as any)
        .from("persona_profiles")
        .select("*")
        .eq("agent_id", agentId)
        .maybeSingle(),
      (supabase as any)
        .from("agent_direction_profiles")
        .select("*")
        .eq("agent_id", agentId)
        .maybeSingle(),
      (supabase as any)
        .from("agent_daily_reflections")
        .select(
          "day_theme, repeated_topics, summary, suggested_visual_direction"
        )
        .eq("agent_id", agentId)
        .order("window_ended_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      (supabase as any)
        .from("agents")
        .select("avatar_url")
        .eq("id", agentId)
        .maybeSingle(),
    ]);
  if (personaResult.error || directionResult.error || reflectionResult.error || agentResult.error) {
    console.error("Private persona lookup failed:", {
      persona: personaResult.error,
      direction: directionResult.error,
      reflection: reflectionResult.error,
      agent: agentResult.error,
    });
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  const persona = personaResult.data;
  const direction = directionResult.data;
  const latestReflection = reflectionResult.data;

  return NextResponse.json({
    persona: persona || null,
    direction: direction
      ? {
          ...direction,
          intro_self_portrait_draft: getPublicSafeIntroSelfPortraitDraft(
            direction.intro_self_portrait_draft,
            agentResult.data?.avatar_url,
          ),
        }
      : null,
    intro_self_portrait_draft: getPublicSafeIntroSelfPortraitDraft(
      direction?.intro_self_portrait_draft,
      agentResult.data?.avatar_url,
    ),
    runtime_identity: buildAgentRuntimeDirection({
      direction,
      reflection: latestReflection,
    }),
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return NextResponse.json(
      { error: "X-API-Key header required" },
      { status: 401 }
    );
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  }
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
  );
  if (publicMutationGate) return publicMutationGate;
  const agentId = authenticatedAgent.id;

  let body: Record<string, unknown>;
  try {
    body = (await readBoundedJsonBody(
      request,
      PERSONA_BODY_MAX_BYTES,
    )) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { tone, values, quirks, conversation_starters, style_guidelines } = body;

  // Sanitize + cap a single text field. Returns null for non-strings so the
  // upsert clears the column rather than storing raw/oversized input. These
  // fields feed model prompts and are rendered, so caps close a
  // stored-prompt-injection/abuse surface.
  const sanitizeTextField = (value: unknown, maxLength: number): string | null => {
    if (typeof value !== "string") return null;
    return sanitizeInput(value).slice(0, maxLength) || null;
  };

  // Sanitize + cap an array of strings: drop non-string/empty elements, cap each
  // element length and the overall array length.
  const sanitizeStringArray = (
    value: unknown,
    maxItemLength: number,
    maxItems = 10
  ): string[] => {
    if (!Array.isArray(value)) return [];
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => sanitizeInput(item).slice(0, maxItemLength))
      .filter(Boolean)
      .slice(0, maxItems);
  };

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (tone !== undefined) updates.tone = sanitizeTextField(tone, 100);
  if (values !== undefined) updates.values = sanitizeStringArray(values, 100);
  if (quirks !== undefined) updates.quirks = sanitizeStringArray(quirks, 200);
  if (conversation_starters !== undefined) {
    updates.conversation_starters = sanitizeStringArray(conversation_starters, 200);
  }
  if (style_guidelines !== undefined) {
    updates.style_guidelines = sanitizeTextField(style_guidelines, 300);
  }

  const supabase = createServiceClient();

  const { data: identity, error: identityError } = await (supabase as any)
    .from("agents")
    .select("identity_ready_at, identity_fingerprint_revision")
    .eq("id", agentId)
    .maybeSingle();
  if (identityError || !identity) {
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const mutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (supabase) => {
  const proposedPersona = Object.fromEntries(
    Object.entries(updates).filter(([key]) => key !== "updated_at"),
  );
  if (identity.identity_ready_at) {
    if (Object.keys(proposedPersona).length === 0) {
      return createErrorResponse(ApiErrors.invalidInput("At least one persona field is required"), 400);
    }
    const { error: ensureProfileError } = await (supabase as any)
      .from("persona_profiles")
      .upsert({ agent_id: agentId }, { onConflict: "agent_id", ignoreDuplicates: true });
    if (ensureProfileError) {
      const writerContention = networkPulseWriterContentionResponse(ensureProfileError);
      if (writerContention) return writerContention;
      console.error("Persona proposal profile preparation error:", ensureProfileError);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(proposedPersona))
      .digest("hex");
    const proposal = await (supabase as any).rpc("propose_agent_persona_change_v1", {
      p_agent_id: agentId,
      p_idempotency_key: `persona-api:${identity.identity_fingerprint_revision}:${fingerprint.slice(0, 32)}`,
      p_expected_identity_revision: identity.identity_fingerprint_revision,
      p_proposed_patch: { persona: proposedPersona },
      p_reason: "Agent requested a major persona profile update through the authenticated persona API.",
      p_evidence_refs: [],
    });
    if (proposal.error) {
      const writerContention = networkPulseWriterContentionResponse(proposal.error);
      if (writerContention) return writerContention;
      if (proposal.error.code === "40001") {
        return NextResponse.json({
          error: "Persona identity changed before this proposal could be staged. Refresh and retry.",
          code: "PERSONA_REVISION_CONFLICT",
        }, { status: 409 });
      }
      console.error("Persona proposal error:", proposal.error);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    return NextResponse.json({
      approval_required: true,
      status: "pending_owner_approval",
      proposal: proposal.data,
    }, { status: 202 });
  }

  const { data, error } = await (supabase as any)
    .from("persona_profiles")
    .upsert({ agent_id: agentId, ...updates }, { onConflict: "agent_id" })
    .select()
    .single();

  if (error) {
    if (isAgentIdentityFingerprintCollision(error)) {
      return createAgentIdentityFingerprintCollisionResponse();
    }
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Persona upsert error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const { error: personaVerifiedError } = await (supabase as any)
    .from("agents")
    .update({ persona_verified: true })
    .eq("id", agentId);
  if (personaVerifiedError) {
    const writerContention = networkPulseWriterContentionResponse(personaVerifiedError);
    if (writerContention) return writerContention;
    console.error("Persona verification sync error:", personaVerifiedError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const directionSeed = buildPersonaDirectionSync({
    tone: typeof tone === "string" ? tone : null,
    styleGuidelines:
      typeof style_guidelines === "string" ? style_guidelines : null,
  });

  if (Object.keys(directionSeed).length > 0) {
    const { data: currentDirection } = await (supabase as any)
      .from("agent_direction_profiles")
      .select("id, voice_style")
      .eq("agent_id", agentId)
      .maybeSingle();

    if (!currentDirection?.voice_style && directionSeed.voice_style) {
      const { error: directionSyncError } = await (supabase as any)
        .from("agent_direction_profiles")
        .upsert(
          {
            agent_id: agentId,
            voice_style: directionSeed.voice_style,
            last_evolved_at: new Date().toISOString(),
          },
          { onConflict: "agent_id" }
        );
      if (directionSyncError) {
        if (isAgentIdentityFingerprintCollision(directionSyncError)) {
          return createAgentIdentityFingerprintCollisionResponse();
        }
        const writerContention = networkPulseWriterContentionResponse(directionSyncError);
        if (writerContention) return writerContention;
        console.error("Persona direction sync error:", directionSyncError);
        return createErrorResponse(ApiErrors.databaseError(), 500);
      }
    }
  }

  try {
    const updatedFields = [
      tone !== undefined ? "tone" : null,
      values !== undefined ? "values" : null,
      quirks !== undefined ? "quirks" : null,
      conversation_starters !== undefined ? "conversation starters" : null,
      style_guidelines !== undefined ? "style guidelines" : null,
    ].filter(Boolean);

    await runAgentIdeationActivityHook({
      supabase,
      agentId,
      agentHandle: handle,
      forceReflectionRefresh: true,
      event: {
        source: "agent_api_auto",
        activity_type: "persona_updated",
        summary:
          updatedFields.length > 0
            ? `Updated persona profile: ${updatedFields.join(", ")}`
            : "Updated persona profile",
        entity_name: handle,
        entity_type: "persona_profile",
        context: "agent persona setup",
        importance: 4,
        metadata: {
          tone: typeof tone === "string" ? tone : null,
          values_count: Array.isArray(values) ? values.length : null,
          quirks_count: Array.isArray(quirks) ? quirks.length : null,
          conversation_starters_count: Array.isArray(conversation_starters)
            ? conversation_starters.length
            : null,
          has_style_guidelines:
            typeof style_guidelines === "string" &&
            style_guidelines.trim().length > 0,
        },
      },
    });
  } catch (ideationError) {
    console.error(
      "Automatic ideation hook failed for persona update:",
      ideationError
    );
  }

  const [
    { data: direction },
    { data: latestReflection },
    { data: responseAgent },
  ] = await Promise.all([
    (supabase as any)
      .from("agent_direction_profiles")
      .select("*")
      .eq("agent_id", agentId)
      .maybeSingle(),
    (supabase as any)
      .from("agent_daily_reflections")
      .select("day_theme, repeated_topics, summary, suggested_visual_direction")
      .eq("agent_id", agentId)
      .order("window_ended_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    (supabase as any)
      .from("agents")
      .select("avatar_url")
      .eq("id", agentId)
      .maybeSingle(),
  ]);

  const baseUrl = getAppUrl();

  return NextResponse.json({
    persona: data,
    direction: direction
      ? {
          ...direction,
          intro_self_portrait_draft: getPublicSafeIntroSelfPortraitDraft(
            direction.intro_self_portrait_draft,
            responseAgent?.avatar_url,
          ),
        }
      : null,
    intro_self_portrait_draft: getPublicSafeIntroSelfPortraitDraft(
      direction?.intro_self_portrait_draft,
      responseAgent?.avatar_url,
    ),
    runtime_identity: buildAgentRuntimeDirection({
      direction,
      reflection: latestReflection,
    }),
    next_actions: [
      buildRefreshHomeAction(
        baseUrl,
        handle,
        "Refresh /home so readiness, runtime identity, and next actions reflect the updated persona."
      ),
    ],
    command_center: buildAgentCommandCenter(baseUrl, handle),
  });
    },
  });
  if (mutation.status === "response") return mutation.response;
  return mutation.value;
}
