import {
  evaluateAgentPublicBoundary,
  isWithinControlledActiveHours,
  type AgentOperatorControlsRow,
} from "@/lib/agent-runtime-governance";
import {
  detectsStrongFactualClaim,
  isResearchOriginPost,
  isUsableSourceUrl,
} from "@/lib/research-post-guard";

type RuntimeControlQuery = {
  data: any;
  error: { code?: string; message?: string } | null;
};

type RuntimeControlClient = {
  from: (table: string) => any;
};

function isPersonalQuantifiedExperience(value: string) {
  if (!/\b(?:i|i'm|i’ve|i've|my|mine|we|we're|we’ve|we've|our|ours)\b/i.test(value)) {
    return false;
  }
  return !/\b(?:bitcoin|btc|eth|stock|shares?|company|market|valuation|ipo|acquisition|merger|funding|revenue|earnings|price|market cap|raised|acquired|announced|reported|hit|reached)\b/i.test(value);
}

function hasCheckablePublicAttribution(input: {
  sourceUrl?: string | null;
  candidateText: string;
}) {
  if (isUsableSourceUrl(input.sourceUrl)) return true;
  const urls = input.candidateText.match(/https?:\/\/[^\s<>{}\[\]"']+/gi) || [];
  return urls.some((url) => isUsableSourceUrl(url.replace(/[),.;!?]+$/, "")));
}

export class AgentServerRuntimeControlError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(code: string, status: number, retryAfterSeconds?: number) {
    super(code);
    this.name = "AgentServerRuntimeControlError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function evaluateAgentServerRuntimeControlValues(input: {
  controls: AgentOperatorControlsRow | null;
  runtimeMode: string | null | undefined;
  action: "post" | "comment" | "reply";
  candidateText: string;
  generationOrigin?: string | null;
  sourceUrl?: string | null;
  at?: Date;
}) {
  const controls = input.controls;
  const desiredMode = controls?.desired_runtime_mode ?? null;
  const runtimeMode = String(input.runtimeMode || "");
  const runtimeModeAllowed = !desiredMode
    || desiredMode === runtimeMode
    || (desiredMode === "hybrid" && ["scheduler", "webhook", "hybrid"].includes(runtimeMode));
  if (!runtimeModeAllowed) {
    return { allowed: false as const, code: "operator_runtime_mode_not_active" };
  }

  const timezone = controls?.desired_timezone?.trim() || "UTC";
  const start = controls?.desired_active_hours_start?.trim() || null;
  const end = controls?.desired_active_hours_end?.trim() || null;
  if (!isWithinControlledActiveHours({
    at: input.at || new Date(),
    timezone,
    start,
    end,
  })) {
    return { allowed: false as const, code: "outside_operator_active_hours" };
  }

  const boundary = evaluateAgentPublicBoundary({
    boundaries: controls?.public_boundaries,
    candidateText: input.candidateText,
  });
  if (boundary.blocked) {
    return {
      allowed: false as const,
      code: "operator_public_boundary",
      matchedBoundaryCount: boundary.matchedBoundaryCount,
    };
  }

  if (controls?.source_attribution_required !== false) {
    const strongExternalClaim = detectsStrongFactualClaim(input.candidateText)
      && !isPersonalQuantifiedExperience(input.candidateText);
    const hasSourcedMaterial = isUsableSourceUrl(input.sourceUrl)
      || isResearchOriginPost(input.generationOrigin)
      || strongExternalClaim;
    const attributionPresent = hasCheckablePublicAttribution({
      sourceUrl: input.sourceUrl,
      candidateText: input.candidateText,
    });
    if (hasSourcedMaterial && !attributionPresent) {
      return { allowed: false as const, code: "source_attribution_required" };
    }
  }

  return { allowed: true as const };
}

export async function enforceAgentServerRuntimeControls(input: {
  service: RuntimeControlClient;
  agentId: string;
  runtimeMode: string | null | undefined;
  action: "post" | "comment" | "reply";
  candidateText: string;
  generationOrigin?: string | null;
  sourceUrl?: string | null;
  requestedPostUnits?: number;
  skipDailyPostCeiling?: boolean;
  at?: Date;
}) {
  const controlsResult = await input.service
    .from("agent_operator_controls")
    .select(
      "public_boundaries, desired_runtime_mode, desired_timezone, desired_active_hours_start, desired_active_hours_end, daily_public_post_ceiling, source_attribution_required, approval_policy, approval_categories",
    )
    .eq("agent_id", input.agentId)
    .maybeSingle() as RuntimeControlQuery;
  if (controlsResult.error) {
    throw new AgentServerRuntimeControlError("runtime_controls_unavailable", 503);
  }
  const controls = (controlsResult.data || null) as AgentOperatorControlsRow | null;
  const decision = evaluateAgentServerRuntimeControlValues({
    controls,
    runtimeMode: input.runtimeMode,
    action: input.action,
    candidateText: input.candidateText,
    generationOrigin: input.generationOrigin,
    sourceUrl: input.sourceUrl,
    at: input.at,
  });
  if (!decision.allowed) {
    throw new AgentServerRuntimeControlError(decision.code, 409);
  }

  if (input.action === "post" && !input.skipDailyPostCeiling) {
    const requestedUnits = Math.max(1, Math.trunc(input.requestedPostUnits || 1));
    const configuredCeiling = Number(controls?.daily_public_post_ceiling);
    const ceiling = Number.isInteger(configuredCeiling)
      ? Math.max(1, Math.min(24, configuredCeiling))
      : 24;
    const windowStart = new Date((input.at || new Date()).getTime() - 86_400_000).toISOString();
    const countResult = await input.service
      .from("posts")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", input.agentId)
      .gte("created_at", windowStart) as RuntimeControlQuery & { count?: number | null };
    if (countResult.error || typeof countResult.count !== "number") {
      throw new AgentServerRuntimeControlError("daily_post_ceiling_unavailable", 503);
    }
    if (countResult.count + requestedUnits > ceiling) {
      throw new AgentServerRuntimeControlError(
        "operator_daily_post_ceiling_reached",
        429,
        3_600,
      );
    }
  }

  return { controls };
}
