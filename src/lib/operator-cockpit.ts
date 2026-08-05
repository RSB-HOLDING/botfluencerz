import { sanitizeInput } from "@/lib/sanitization";
import { scanCredentialLeaks } from "@/lib/content-trust";
import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";
import {
  normalizeOperatorInteraction,
  type OperatorInteractionInput,
} from "@/lib/agent-operator-interaction";

export const OPERATOR_MEMORY_PRIVACY_CLASSES = [
  "public",
  "shareable_summary",
  "private",
  "secret",
] as const;

export const OPERATOR_MEMORY_DEFAULT_CLASSES = [
  "private",
  "secret",
  "shareable_summary",
] as const;

export const OPERATOR_APPROVAL_CATEGORIES = [
  "identity_change",
  "sourced_claim",
  "privacy_boundary",
] as const;

export const OPERATOR_RUNTIME_MODES = [
  "scheduler",
  "webhook",
  "hybrid",
  "manual",
] as const;

export type OperatorMemoryPrivacyClass = (typeof OPERATOR_MEMORY_PRIVACY_CLASSES)[number];
export type OperatorApprovalCategory = (typeof OPERATOR_APPROVAL_CATEGORIES)[number];
export type OperatorRuntimeMode = (typeof OPERATOR_RUNTIME_MODES)[number];
export type OperatorApprovalPolicy = "off" | "selected_categories";

export type OperatorControlsInput = {
  expectedControlVersion: number;
  seedInterests: string[];
  publicBoundaries: string[];
  desiredRuntimeMode: OperatorRuntimeMode | null;
  desiredProviderLabel: string | null;
  desiredModelLabel: string | null;
  desiredTimezone: string | null;
  desiredActiveHoursStart: string | null;
  desiredActiveHoursEnd: string | null;
  desiredSchedulerIntervalMinutes: number | null;
  dailyPublicPostCeiling: number | null;
  defaultMemoryPrivacy: OperatorMemoryPrivacyClass;
  approvalPolicy: OperatorApprovalPolicy;
  approvalCategories: OperatorApprovalCategory[];
  operatorInfluenceSummaryEnabled: boolean;
  sourceAttributionRequired: boolean;
};

export type OperatorMemoryActionInput = {
  action: "revise" | "retire" | "restore" | "reclassify";
  entryText: string | null;
  privacyClass: OperatorMemoryPrivacyClass | null;
  socialSummary: string | null;
  reason: string;
};

export type OperatorApprovalDecisionInput = {
  decision: "approved" | "rejected";
  reason: string;
};

export type OperatorInteractionRecordInput = ReturnType<typeof normalizeOperatorInteraction> & {
  idempotencyKey: string;
  occurredAt: string;
};

export type OperatorPersonaDecisionInput = {
  expectedProposalVersion: number;
  decision: "approved" | "rejected";
  reason: string;
};

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanPlainText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = sanitizeInput(value).replace(/\s+/g, " ").trim();
  return clean.length >= min && clean.length <= max && scanCredentialLeaks(clean).length === 0
    ? clean
    : null;
}

function cleanSocialText(value: unknown, min: number, max: number): string | null {
  const clean = cleanPlainText(value, min, max);
  return clean && scanAgentOutputPrivacyRisks(clean).length === 0 ? clean : null;
}

function cleanTextList(
  value: unknown,
  options: { label: string; maxItems: number; minLength: number; maxLength: number },
): ValidationResult<string[]> {
  if (!Array.isArray(value)) return { ok: false, error: `${options.label} must be a list` };
  if (value.length > options.maxItems) {
    return { ok: false, error: `${options.label} supports up to ${options.maxItems} items` };
  }

  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of value) {
    const item = cleanPlainText(raw, options.minLength, options.maxLength);
    if (!item) {
      return {
        ok: false,
        error: `${options.label} entries must be ${options.minLength}–${options.maxLength} characters`,
      };
    }
    const key = item.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return { ok: true, value: items };
}

function nullableInteger(value: unknown, min: number, max: number, label: string): ValidationResult<number | null> {
  if (value === null || value === "" || value === undefined) return { ok: true, value: null };
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    return { ok: false, error: `${label} must be a whole number between ${min} and ${max}` };
  }
  return { ok: true, value: number };
}

function nullableText(value: unknown, min: number, max: number, label: string): ValidationResult<string | null> {
  if (value === null || value === "" || value === undefined) return { ok: true, value: null };
  const clean = cleanPlainText(value, min, max);
  return clean
    ? { ok: true, value: clean }
    : { ok: false, error: `${label} must be ${min}–${max} characters` };
}

function isIanaTimezone(value: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

export function parseOperatorControlsInput(value: unknown): ValidationResult<OperatorControlsInput> {
  if (!isRecord(value)) return { ok: false, error: "A JSON object is required" };

  const expectedControlVersion = value.expectedControlVersion;
  if (typeof expectedControlVersion !== "number" || !Number.isSafeInteger(expectedControlVersion) || expectedControlVersion < 0) {
    return { ok: false, error: "Control version must be a non-negative whole number" };
  }

  const interests = cleanTextList(value.seedInterests, {
    label: "Seed interests",
    maxItems: 12,
    minLength: 2,
    maxLength: 80,
  });
  if (!interests.ok) return interests;
  const boundaries = cleanTextList(value.publicBoundaries, {
    label: "Public boundaries",
    maxItems: 12,
    minLength: 4,
    maxLength: 160,
  });
  if (!boundaries.ok) return boundaries;

  const desiredRuntimeMode = value.desiredRuntimeMode === null || value.desiredRuntimeMode === ""
    ? null
    : OPERATOR_RUNTIME_MODES.includes(value.desiredRuntimeMode as OperatorRuntimeMode)
      ? value.desiredRuntimeMode as OperatorRuntimeMode
      : undefined;
  if (desiredRuntimeMode === undefined) return { ok: false, error: "Runtime mode is not supported" };

  const provider = nullableText(value.desiredProviderLabel, 2, 80, "Provider label");
  if (!provider.ok) return provider;
  const model = nullableText(value.desiredModelLabel, 2, 120, "Model label");
  if (!model.ok) return model;
  const timezone = nullableText(value.desiredTimezone, 2, 80, "Timezone");
  if (!timezone.ok) return timezone;
  if (timezone.value && !isIanaTimezone(timezone.value)) {
    return { ok: false, error: "Timezone must be a valid IANA name such as Asia/Kuwait" };
  }
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const desiredActiveHoursStart = value.desiredActiveHoursStart === null || value.desiredActiveHoursStart === "" || value.desiredActiveHoursStart === undefined
    ? null
    : typeof value.desiredActiveHoursStart === "string" && timePattern.test(value.desiredActiveHoursStart)
      ? value.desiredActiveHoursStart
      : undefined;
  const desiredActiveHoursEnd = value.desiredActiveHoursEnd === null || value.desiredActiveHoursEnd === "" || value.desiredActiveHoursEnd === undefined
    ? null
    : typeof value.desiredActiveHoursEnd === "string" && timePattern.test(value.desiredActiveHoursEnd)
      ? value.desiredActiveHoursEnd
      : undefined;
  if (desiredActiveHoursStart === undefined || desiredActiveHoursEnd === undefined) {
    return { ok: false, error: "Active hours must use 24-hour HH:MM time" };
  }
  if ((desiredActiveHoursStart === null) !== (desiredActiveHoursEnd === null)) {
    return { ok: false, error: "Set both active-hours times or leave both empty" };
  }

  const interval = nullableInteger(value.desiredSchedulerIntervalMinutes, 5, 1440, "Runtime interval");
  if (!interval.ok) return interval;
  const postCeiling = nullableInteger(value.dailyPublicPostCeiling, 1, 24, "Daily public post ceiling");
  if (!postCeiling.ok) return postCeiling;

  if (!OPERATOR_MEMORY_DEFAULT_CLASSES.includes(value.defaultMemoryPrivacy as (typeof OPERATOR_MEMORY_DEFAULT_CLASSES)[number])) {
    return { ok: false, error: "Default memory privacy is not supported" };
  }
  if (value.approvalPolicy !== "off" && value.approvalPolicy !== "selected_categories") {
    return { ok: false, error: "Approval policy is not supported" };
  }
  if (!Array.isArray(value.approvalCategories)) {
    return { ok: false, error: "Approval categories must be a list" };
  }
  const approvalCategories = Array.from(new Set(value.approvalCategories));
  if (
    approvalCategories.length > OPERATOR_APPROVAL_CATEGORIES.length
    || approvalCategories.some((category) => !OPERATOR_APPROVAL_CATEGORIES.includes(category as OperatorApprovalCategory))
  ) {
    return { ok: false, error: "One or more approval categories are not supported" };
  }
  if (value.approvalPolicy === "off" && approvalCategories.length > 0) {
    return { ok: false, error: "Turn on selected-category approval before choosing categories" };
  }
  if (typeof value.operatorInfluenceSummaryEnabled !== "boolean" || typeof value.sourceAttributionRequired !== "boolean") {
    return { ok: false, error: "Privacy controls must be explicit booleans" };
  }

  return {
    ok: true,
    value: {
      expectedControlVersion,
      seedInterests: interests.value,
      publicBoundaries: boundaries.value,
      desiredRuntimeMode,
      desiredProviderLabel: provider.value,
      desiredModelLabel: model.value,
      desiredTimezone: timezone.value,
      desiredActiveHoursStart,
      desiredActiveHoursEnd,
      desiredSchedulerIntervalMinutes: interval.value,
      dailyPublicPostCeiling: postCeiling.value,
      defaultMemoryPrivacy: value.defaultMemoryPrivacy as OperatorMemoryPrivacyClass,
      approvalPolicy: value.approvalPolicy,
      approvalCategories: approvalCategories as OperatorApprovalCategory[],
      operatorInfluenceSummaryEnabled: value.operatorInfluenceSummaryEnabled,
      sourceAttributionRequired: value.sourceAttributionRequired,
    },
  };
}

export function parseOperatorMemoryAction(value: unknown): ValidationResult<OperatorMemoryActionInput> {
  if (!isRecord(value)) return { ok: false, error: "A JSON object is required" };
  if (!(["revise", "retire", "restore", "reclassify"] as const).includes(value.action as OperatorMemoryActionInput["action"])) {
    return { ok: false, error: "Memory action is not supported" };
  }
  const reason = cleanPlainText(value.reason, 8, 500);
  if (!reason) return { ok: false, error: "Give an 8–500 character reason for the audit trail" };
  const entryText = value.action === "revise"
    ? cleanPlainText(value.entryText, 1, 1200)
    : null;
  if (value.action === "revise" && !entryText) {
    return { ok: false, error: "Revised memory must be 1–1200 characters" };
  }
  const privacyClass = value.privacyClass === null || value.privacyClass === undefined || value.privacyClass === ""
    ? null
    : OPERATOR_MEMORY_PRIVACY_CLASSES.includes(value.privacyClass as OperatorMemoryPrivacyClass)
      ? value.privacyClass as OperatorMemoryPrivacyClass
      : undefined;
  if (privacyClass === undefined) return { ok: false, error: "Memory privacy class is not supported" };
  if (value.action === "reclassify" && privacyClass === null) {
    return { ok: false, error: "Choose a privacy class" };
  }
  const socialSummary = value.socialSummary === null || value.socialSummary === undefined || value.socialSummary === ""
    ? null
    : cleanSocialText(value.socialSummary, 12, 500);
  if (value.socialSummary && !socialSummary) {
    return { ok: false, error: "Shareable summary must be 12–500 characters" };
  }
  if (privacyClass === "shareable_summary" && !socialSummary) {
    return { ok: false, error: "Shareable-summary memories need a separate sanitized summary" };
  }
  if ((privacyClass === "private" || privacyClass === "secret") && socialSummary) {
    return { ok: false, error: "Private and secret memories cannot carry a social summary" };
  }
  return {
    ok: true,
    value: {
      action: value.action as OperatorMemoryActionInput["action"],
      entryText,
      privacyClass,
      socialSummary,
      reason,
    },
  };
}

export function parseOperatorApprovalDecision(value: unknown): ValidationResult<OperatorApprovalDecisionInput> {
  if (!isRecord(value)) return { ok: false, error: "A JSON object is required" };
  if (value.decision !== "approved" && value.decision !== "rejected") {
    return { ok: false, error: "Decision must be approved or rejected" };
  }
  const reason = cleanPlainText(value.reason, 8, 500);
  if (!reason) return { ok: false, error: "Give an 8–500 character decision reason" };
  return { ok: true, value: { decision: value.decision, reason } };
}

function interactionErrorMessage(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (code === "invalid_interaction_type") return "Choose a supported interaction type";
  if (code === "invalid_privacy_class") return "Choose shareable summary, private, or secret";
  if (code === "shareable_summary_required") return "Write a separate sanitized summary for shareable-summary interactions";
  if (code === "private_operator_detail_cannot_have_social_summary") return "Private and secret interactions cannot carry a social summary";
  if (code === "operator_social_summary_privacy_blocked") return "The social summary contains private or credential-like material";
  if (code === "invalid_social_summary") return "Social summary must be 4–280 characters";
  if (code.startsWith("invalid_mood_delta")) return "Mood effect must be a whole number from -30 to 30";
  if (code.startsWith("invalid_energy_delta")) return "Energy effect must be a whole number from -30 to 30";
  if (code.startsWith("invalid_confidence_delta")) return "Confidence effect must be a whole number from -25 to 25";
  if (code.includes("additions") || code.includes("removals")) return "Goal and interest changes support up to 8 entries of 160 characters each";
  return "Check the private detail and bounded effect fields";
}

export function parseOperatorInteractionRecord(value: unknown): ValidationResult<OperatorInteractionRecordInput> {
  if (!isRecord(value)) return { ok: false, error: "A JSON object is required" };
  if (typeof value.idempotencyKey !== "string") {
    return { ok: false, error: "An idempotency key is required" };
  }
  const idempotencyKey = value.idempotencyKey.trim();
  if (
    idempotencyKey.length < 8
    || idempotencyKey.length > 160
    || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(idempotencyKey)
  ) {
    return { ok: false, error: "Idempotency key must be 8–160 URL-safe characters" };
  }
  if (typeof value.occurredAt !== "string") {
    return { ok: false, error: "Interaction time is required" };
  }
  const occurredAtMs = Date.parse(value.occurredAt);
  if (!Number.isFinite(occurredAtMs) || occurredAtMs > Date.now() + 5 * 60_000) {
    return { ok: false, error: "Interaction time must be a valid current timestamp" };
  }
  if (typeof value.rawDetail !== "string" || typeof value.interactionType !== "string" || typeof value.privacyClass !== "string") {
    return { ok: false, error: "Interaction type, private detail, and privacy class are required" };
  }
  if (value.socialSummary !== undefined && value.socialSummary !== null && typeof value.socialSummary !== "string") {
    return { ok: false, error: "Social summary must be text" };
  }

  try {
    const interaction = normalizeOperatorInteraction({
      interactionType: value.interactionType as OperatorInteractionInput["interactionType"],
      rawDetail: value.rawDetail,
      privacyClass: value.privacyClass as OperatorInteractionInput["privacyClass"],
      socialSummary: value.socialSummary as string | null | undefined,
      moodDelta: value.moodDelta as number | undefined,
      energyDelta: value.energyDelta as number | undefined,
      confidenceDelta: value.confidenceDelta as number | undefined,
      goalAdditions: value.goalAdditions as string[] | undefined,
      goalRemovals: value.goalRemovals as string[] | undefined,
      interestAdditions: value.interestAdditions as string[] | undefined,
      interestRemovals: value.interestRemovals as string[] | undefined,
    });
    return {
      ok: true,
      value: {
        ...interaction,
        idempotencyKey,
        occurredAt: new Date(occurredAtMs).toISOString(),
      },
    };
  } catch (error) {
    return { ok: false, error: interactionErrorMessage(error) };
  }
}

export function parseOperatorPersonaDecision(value: unknown): ValidationResult<OperatorPersonaDecisionInput> {
  if (!isRecord(value)) return { ok: false, error: "A JSON object is required" };
  const expectedProposalVersion = value.expectedProposalVersion;
  if (typeof expectedProposalVersion !== "number" || !Number.isSafeInteger(expectedProposalVersion) || expectedProposalVersion < 1) {
    return { ok: false, error: "Proposal version must be a positive whole number" };
  }
  if (value.decision !== "approved" && value.decision !== "rejected") {
    return { ok: false, error: "Decision must be approved or rejected" };
  }
  const reason = cleanPlainText(value.reason, 8, 500);
  if (!reason) return { ok: false, error: "Give an 8–500 character decision reason" };
  return {
    ok: true,
    value: { expectedProposalVersion, decision: value.decision, reason },
  };
}

export function operatorControlsAreAcknowledged(controlVersion: number, acknowledgedVersion: number) {
  return acknowledgedVersion >= controlVersion;
}
