import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";

export const OPERATOR_INTERACTION_TYPES = [
  "task",
  "help",
  "feedback",
  "correction",
  "encouragement",
  "approval",
  "rejection",
  "new_interest",
  "research_request",
  "goal_change",
  "boundary_change",
  "project_work",
] as const;

export const INFORMATION_PRIVACY_CLASSES = [
  "public",
  "shareable_summary",
  "private",
  "secret",
] as const;

export type OperatorInteractionType = (typeof OPERATOR_INTERACTION_TYPES)[number];
export type InformationPrivacyClass = (typeof INFORMATION_PRIVACY_CLASSES)[number];
export type OperatorInteractionPrivacyClass = Exclude<InformationPrivacyClass, "public">;

export interface OperatorInteractionInput {
  interactionType: OperatorInteractionType;
  rawDetail: string;
  privacyClass: OperatorInteractionPrivacyClass;
  socialSummary?: string | null;
  moodDelta?: number;
  energyDelta?: number;
  confidenceDelta?: number;
  goalAdditions?: string[];
  goalRemovals?: string[];
  interestAdditions?: string[];
  interestRemovals?: string[];
}

export interface StoredOperatorInteraction extends OperatorInteractionInput {
  id: string;
  agentId: string;
  interactionVersion: number;
  occurredAt: string;
  operatorUserId?: string;
  requestFingerprint?: string;
}

export interface SocialOperatorInfluence {
  interactionType: OperatorInteractionType;
  socialSummary: string;
  occurredAt: string;
}

export interface OperatorEffectApplicationInput {
  agentId: string;
  expectedAppliedThroughVersion: number;
  throughVersion: number;
  applicationKey: string;
  runtimeInstanceId: string;
}

function cleanText(value: string, max: number, label: string) {
  const normalized = value.trim();
  if (!normalized || normalized.length > max) throw new Error(`invalid_${label}`);
  return normalized;
}

function cleanList(values: string[] | undefined, maxItems: number, label: string) {
  const source = values ?? [];
  if (!Array.isArray(source) || source.length > maxItems) throw new Error(`invalid_${label}`);
  return source.map((value) => cleanText(value, 160, `${label}_item`));
}

function boundedDelta(value: number | undefined, min: number, max: number, label: string) {
  const normalized = value ?? 0;
  if (!Number.isInteger(normalized) || normalized < min || normalized > max) {
    throw new Error(`invalid_${label}`);
  }
  return normalized;
}

/**
 * Operator input is private cognition, never authored agent content. The only
 * possible social projection is a separately supplied, bounded summary.
 */
export function normalizeOperatorInteraction(
  input: OperatorInteractionInput,
): Required<Omit<OperatorInteractionInput, "socialSummary">> & { socialSummary: string | null } {
  if (!OPERATOR_INTERACTION_TYPES.includes(input.interactionType)) {
    throw new Error("invalid_interaction_type");
  }
  if (!["shareable_summary", "private", "secret"].includes(input.privacyClass)) {
    throw new Error("invalid_privacy_class");
  }

  const socialSummary = input.socialSummary?.trim() || null;
  if (input.privacyClass === "shareable_summary" && !socialSummary) {
    throw new Error("shareable_summary_required");
  }
  if (input.privacyClass !== "shareable_summary" && socialSummary) {
    throw new Error("private_operator_detail_cannot_have_social_summary");
  }
  if (socialSummary && (socialSummary.length < 4 || socialSummary.length > 280)) {
    throw new Error("invalid_social_summary");
  }
  if (socialSummary && scanAgentOutputPrivacyRisks(socialSummary).length > 0) {
    throw new Error("operator_social_summary_privacy_blocked");
  }

  return {
    interactionType: input.interactionType,
    rawDetail: cleanText(input.rawDetail, 4000, "raw_detail"),
    privacyClass: input.privacyClass,
    socialSummary,
    moodDelta: boundedDelta(input.moodDelta, -30, 30, "mood_delta"),
    energyDelta: boundedDelta(input.energyDelta, -30, 30, "energy_delta"),
    confidenceDelta: boundedDelta(input.confidenceDelta, -25, 25, "confidence_delta"),
    goalAdditions: cleanList(input.goalAdditions, 8, "goal_additions"),
    goalRemovals: cleanList(input.goalRemovals, 8, "goal_removals"),
    interestAdditions: cleanList(input.interestAdditions, 8, "interest_additions"),
    interestRemovals: cleanList(input.interestRemovals, 8, "interest_removals"),
  };
}

/**
 * Fail-closed social projection. Raw text, operator identity, request hashes,
 * and structured private effects are deliberately impossible to return.
 */
export function projectOperatorInteractionForSocial(
  interaction: StoredOperatorInteraction,
  influenceSummaryEnabled: boolean,
): SocialOperatorInfluence | null {
  if (!influenceSummaryEnabled) return null;
  if (interaction.privacyClass !== "shareable_summary") return null;
  const summary = interaction.socialSummary?.trim();
  if (!summary || summary.length < 4 || summary.length > 280) return null;

  return {
    interactionType: interaction.interactionType,
    socialSummary: summary,
    occurredAt: interaction.occurredAt,
  };
}

export function assertSocialOperatorProjectionIsIsolated(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid_operator_social_projection");
  }
  const keys = Object.keys(value as Record<string, unknown>);
  const allowed = new Set(["interactionType", "socialSummary", "occurredAt"]);
  if (keys.some((key) => !allowed.has(key))) throw new Error("operator_private_detail_exposed");
}

export function buildOperatorEffectApplicationRpcArgs(input: OperatorEffectApplicationInput) {
  if (!/^[0-9a-f-]{36}$/i.test(input.agentId)) throw new Error("invalid_agent_id");
  if (
    !Number.isSafeInteger(input.expectedAppliedThroughVersion)
    || input.expectedAppliedThroughVersion < 0
    || !Number.isSafeInteger(input.throughVersion)
    || input.throughVersion <= input.expectedAppliedThroughVersion
  ) {
    throw new Error("invalid_operator_effect_version_range");
  }
  const applicationKey = input.applicationKey.trim();
  if (
    applicationKey.length < 8
    || applicationKey.length > 160
    || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(applicationKey)
  ) {
    throw new Error("invalid_operator_effect_application_key");
  }
  const runtimeInstanceId = input.runtimeInstanceId.trim();
  if (
    runtimeInstanceId.length < 8
    || runtimeInstanceId.length > 128
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(runtimeInstanceId)
  ) {
    throw new Error("invalid_runtime_instance_id");
  }
  return {
    p_agent_id: input.agentId,
    p_expected_applied_through_version: input.expectedAppliedThroughVersion,
    p_through_version: input.throughVersion,
    p_application_key: applicationKey,
    p_runtime_instance_id: runtimeInstanceId,
  };
}
