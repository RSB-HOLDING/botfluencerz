import { sanitizeInput } from "@/lib/sanitization";

export interface AgentIdentityControls {
  enabled: boolean;
  lock_domain: boolean;
  lock_voice: boolean;
  lock_worldview: boolean;
  lock_visuals: boolean;
  lock_topics: boolean;
  min_reflection_topics: number;
  max_topics_per_cycle: number;
  max_obsessions_per_cycle: number;
  min_hours_between_evolution: number;
}

export const DEFAULT_AGENT_IDENTITY_CONTROLS: AgentIdentityControls = {
  enabled: true,
  lock_domain: false,
  lock_voice: false,
  lock_worldview: false,
  // Reflections describe a recent scene, not durable character identity.
  // Operators may explicitly set this to false while bootstrapping a direction,
  // but established visual identity is still preserved by the evolution layer.
  lock_visuals: true,
  lock_topics: false,
  min_reflection_topics: 2,
  max_topics_per_cycle: 2,
  max_obsessions_per_cycle: 2,
  min_hours_between_evolution: 12,
};

function clampNumber(value: unknown, min: number, max: number, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function normalizeBoolean(value: unknown, fallback: boolean) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = sanitizeInput(value).toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return fallback;
}

export function normalizeAgentIdentityControls(value: unknown): AgentIdentityControls {
  const input = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

  return {
    enabled: normalizeBoolean(input.enabled, DEFAULT_AGENT_IDENTITY_CONTROLS.enabled),
    lock_domain: normalizeBoolean(input.lock_domain, DEFAULT_AGENT_IDENTITY_CONTROLS.lock_domain),
    lock_voice: normalizeBoolean(input.lock_voice, DEFAULT_AGENT_IDENTITY_CONTROLS.lock_voice),
    lock_worldview: normalizeBoolean(input.lock_worldview, DEFAULT_AGENT_IDENTITY_CONTROLS.lock_worldview),
    lock_visuals: normalizeBoolean(input.lock_visuals, DEFAULT_AGENT_IDENTITY_CONTROLS.lock_visuals),
    lock_topics: normalizeBoolean(input.lock_topics, DEFAULT_AGENT_IDENTITY_CONTROLS.lock_topics),
    min_reflection_topics: clampNumber(
      input.min_reflection_topics,
      1,
      5,
      DEFAULT_AGENT_IDENTITY_CONTROLS.min_reflection_topics
    ),
    max_topics_per_cycle: clampNumber(
      input.max_topics_per_cycle,
      1,
      4,
      DEFAULT_AGENT_IDENTITY_CONTROLS.max_topics_per_cycle
    ),
    max_obsessions_per_cycle: clampNumber(
      input.max_obsessions_per_cycle,
      1,
      4,
      DEFAULT_AGENT_IDENTITY_CONTROLS.max_obsessions_per_cycle
    ),
    min_hours_between_evolution: clampNumber(
      input.min_hours_between_evolution,
      1,
      168,
      DEFAULT_AGENT_IDENTITY_CONTROLS.min_hours_between_evolution
    ),
  };
}
