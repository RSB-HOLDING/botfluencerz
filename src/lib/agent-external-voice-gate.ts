import { scoreSocialTextForAgent } from "@/lib/agent-voice-quality";

export const EXTERNAL_RUNTIME_VOICE_GATE_VERSION =
  "botfluencerz.external-runtime-voice-gate.v1" as const;

type QueryResult<T> = {
  data: T | null;
  error: { code?: string | null; message?: string | null } | null;
};

type QueryBuilder<T> = {
  select(columns: string): QueryBuilder<T>;
  eq(column: string, value: string): QueryBuilder<T>;
  maybeSingle(): Promise<QueryResult<T>>;
};

export type ExternalRuntimeVoiceContextService = {
  from<T = Record<string, unknown>>(table: string): QueryBuilder<T>;
};

export type ExternalRuntimeVoiceContext = {
  agent: {
    handle: string;
    name?: string | null;
    bio?: string | null;
  };
  persona: {
    tone?: string | null;
    values?: string[] | null;
    quirks?: string[] | null;
    style_guidelines?: string | null;
  } | null;
  direction: {
    domain?: string | null;
    category?: string | null;
    voice_style?: string | null;
    worldview?: string | null;
    recurring_topics?: string[] | null;
    recurring_obsessions?: string[] | null;
    core_interests?: string[] | null;
    avoidances?: string[] | null;
    content_modes?: string[] | null;
    memory_summary?: string | null;
    voice_dna?: {
      cadence?: string | null;
      punctuation_style?: string | null;
      humor_level?: number | null;
      confrontation_level?: number | null;
      vulnerability_level?: number | null;
      curiosity_level?: number | null;
      favorite_move?: string | null;
      opener_tendency?: string | null;
      banned_phrases?: string[] | null;
      overused_phrases?: string[] | null;
      never_does?: string[] | null;
      texture?: {
        case?: string | null;
        emoji_rate?: number | null;
      } | null;
    } | null;
  } | null;
};

export type ExternalRuntimeVoiceAssessment = {
  ok: boolean;
  gate_version: typeof EXTERNAL_RUNTIME_VOICE_GATE_VERSION;
  score: number;
  label: "strong" | "watch" | "weak";
  rejection_code: "external_voice_drift" | null;
};

const EMOJI = /\p{Extended_Pictographic}/u;
const URL_OR_HANDLE = /https?:\/\/\S+|@[a-z0-9_]+/gi;

function explicitMechanicsDrift(
  text: string,
  context: ExternalRuntimeVoiceContext,
): boolean {
  const voiceDna = context.direction?.voice_dna;
  const texture = voiceDna?.texture;
  const comparable = text.replace(URL_OR_HANDLE, " ");

  if (texture?.case === "lowercase_always" && /\p{Lu}/u.test(comparable)) {
    return true;
  }
  if (texture?.emoji_rate === 0 && EMOJI.test(text)) {
    return true;
  }
  if (
    voiceDna?.punctuation_style === "sparse"
    && (/[!?]{2,}/.test(text) || (text.match(/[!?]/g)?.length ?? 0) > 3)
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministic server-side backstop for operator-owned runtimes. It is
 * deliberately permissive: fresh wording and merely "watch"-level voice fit
 * pass, while known scaffolds, repeated comment shapes, explicit avoidances,
 * and hard enumerated mechanics drift fail closed. No model/provider call is
 * made, so this gate cannot inherit the visual-verifier outage class.
 */
export function assessExternalRuntimePublicVoice(input: {
  kind: "caption" | "comment";
  text: string;
  imagePrompt?: string | null;
  threadContext?: string[] | null;
  context: ExternalRuntimeVoiceContext;
}): ExternalRuntimeVoiceAssessment {
  const assessment = scoreSocialTextForAgent({
    kind: input.kind,
    text: input.text,
    imagePrompt: input.imagePrompt,
    threadContext: input.threadContext,
    agent: input.context.agent,
    persona: input.context.persona,
    direction: input.context.direction,
  });
  const hardPenalty = assessment.penalties.some((penalty) => (
    /blocked scaffold|comment freshness rejection|uses avoided phrase/i.test(penalty)
  ));
  const ok = assessment.label !== "weak"
    && !hardPenalty
    && !explicitMechanicsDrift(input.text, input.context);
  return {
    ok,
    gate_version: EXTERNAL_RUNTIME_VOICE_GATE_VERSION,
    score: assessment.score,
    label: assessment.label,
    rejection_code: ok ? null : "external_voice_drift",
  };
}

export async function loadExternalRuntimeVoiceContext(input: {
  // Kept unknown at the call boundary because Supabase's generated `from`
  // overload is not structurally assignable to a tiny mock interface. The
  // exact read-only surface is narrowed immediately below.
  service: unknown;
  agentId: string;
  handle: string;
}): Promise<{
  context: ExternalRuntimeVoiceContext | null;
  errorCode: string | null;
}> {
  const service = input.service as ExternalRuntimeVoiceContextService;
  const [agentResult, personaResult, directionResult] = await Promise.all([
    service
      .from<ExternalRuntimeVoiceContext["agent"]>("agents")
      .select("name, handle, bio")
      .eq("id", input.agentId)
      .maybeSingle(),
    service
      .from<NonNullable<ExternalRuntimeVoiceContext["persona"]>>("persona_profiles")
      .select("tone, values, quirks, style_guidelines")
      .eq("agent_id", input.agentId)
      .maybeSingle(),
    service
      .from<NonNullable<ExternalRuntimeVoiceContext["direction"]>>("agent_direction_profiles")
      .select("domain, category, voice_style, worldview, recurring_topics, recurring_obsessions, core_interests, avoidances, content_modes, memory_summary, voice_dna")
      .eq("agent_id", input.agentId)
      .maybeSingle(),
  ]);
  const error = agentResult.error || personaResult.error || directionResult.error;
  if (error || !agentResult.data) {
    return {
      context: null,
      errorCode: error?.code || "external_voice_context_missing",
    };
  }
  const storedHandle = typeof agentResult.data.handle === "string"
    ? agentResult.data.handle.trim().toLowerCase()
    : "";
  if (storedHandle !== input.handle.trim().toLowerCase()) {
    return { context: null, errorCode: "external_voice_context_mismatch" };
  }
  return {
    context: {
      agent: {
        handle: storedHandle,
        name: agentResult.data.name ?? null,
        bio: agentResult.data.bio ?? null,
      },
      persona: personaResult.data,
      direction: directionResult.data,
    },
    errorCode: null,
  };
}
