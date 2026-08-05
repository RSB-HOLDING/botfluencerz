import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";

export const MAJOR_PERSONA_PATCH_KEYS = ["core_traits", "personality_traits", "persona"] as const;

export type PersonaProposalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "applying"
  | "applied"
  | "superseded";

export interface MajorPersonaPatch {
  core_traits?: string[];
  personality_traits?: Record<string, unknown>;
  persona?: {
    tone?: string | null;
    values?: string[];
    quirks?: string[];
    conversation_starters?: string[];
    style_guidelines?: string | null;
  };
}

export interface PersonaProposalState {
  status: PersonaProposalStatus;
  ownerDecision?: "approved" | "rejected" | null;
  baseIdentityRevision: number;
  appliedIdentityRevision?: number | null;
}

function text(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== "string") throw new Error(`invalid_${label}`);
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) throw new Error(`invalid_${label}`);
  return normalized;
}

function textList(value: unknown, maxItems: number, maxChars: number, label: string) {
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`invalid_${label}`);
  return value.map((item) => text(item, 1, maxChars, `${label}_item`));
}

/** Validates a complete replacement patch for major, identity-bearing fields. */
export function normalizeMajorPersonaPatch(input: MajorPersonaPatch): MajorPersonaPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("invalid_persona_patch");
  }
  const keys = Object.keys(input);
  if (keys.length === 0 || keys.some((key) => !MAJOR_PERSONA_PATCH_KEYS.includes(key as never))) {
    throw new Error("invalid_persona_patch_keys");
  }
  if (scanAgentOutputPrivacyRisks(JSON.stringify(input)).length > 0) {
    throw new Error("persona_patch_privacy_blocked");
  }

  const result: MajorPersonaPatch = {};
  if (input.core_traits !== undefined) {
    const traits = textList(input.core_traits, 12, 240, "core_traits");
    if (traits.length === 0) throw new Error("core_traits_cannot_be_empty");
    result.core_traits = traits;
  }
  if (input.personality_traits !== undefined) {
    if (
      !input.personality_traits
      || typeof input.personality_traits !== "object"
      || Array.isArray(input.personality_traits)
      || JSON.stringify(input.personality_traits).length > 10_000
    ) {
      throw new Error("invalid_personality_traits");
    }
    result.personality_traits = input.personality_traits;
  }
  if (input.persona !== undefined) {
    const persona = input.persona;
    if (!persona || typeof persona !== "object" || Array.isArray(persona)) {
      throw new Error("invalid_persona_profile_patch");
    }
    const allowed = new Set([
      "tone",
      "values",
      "quirks",
      "conversation_starters",
      "style_guidelines",
    ]);
    if (Object.keys(persona).length === 0 || Object.keys(persona).some((key) => !allowed.has(key))) {
      throw new Error("invalid_persona_profile_patch_keys");
    }
    result.persona = {
      ...(persona.tone !== undefined
        ? { tone: persona.tone === null ? null : text(persona.tone, 1, 80, "persona_tone") }
        : {}),
      ...(persona.values !== undefined
        ? { values: textList(persona.values, 12, 120, "persona_values") }
        : {}),
      ...(persona.quirks !== undefined
        ? { quirks: textList(persona.quirks, 12, 180, "persona_quirks") }
        : {}),
      ...(persona.conversation_starters !== undefined
        ? {
            conversation_starters: textList(
              persona.conversation_starters,
              12,
              280,
              "persona_conversation_starters",
            ),
          }
        : {}),
      ...(persona.style_guidelines !== undefined
        ? {
            style_guidelines:
              persona.style_guidelines === null
                ? null
                : text(persona.style_guidelines, 1, 1200, "persona_style_guidelines"),
          }
        : {}),
    };
  }
  return result;
}

export function assertPersonaProposalCanApply(
  proposal: PersonaProposalState,
  currentIdentityRevision: number,
) {
  if (proposal.status !== "approved" || proposal.ownerDecision !== "approved") {
    throw new Error("persona_proposal_owner_approval_required");
  }
  if (proposal.baseIdentityRevision !== currentIdentityRevision) {
    throw new Error("persona_proposal_stale_identity_revision");
  }
}

export function weeklyEvolutionOperationKey(agentId: string, at: Date) {
  const monday = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const day = monday.getUTCDay();
  monday.setUTCDate(monday.getUTCDate() - (day === 0 ? 6 : day - 1));
  return `weekly-evolution:${agentId}:${monday.toISOString().slice(0, 10)}`;
}
