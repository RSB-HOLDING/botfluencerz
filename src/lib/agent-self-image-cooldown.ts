export const SELF_IMAGE_COOLDOWN_HOURS = 72;

export type AgentSelfImageRevealMode =
  | "show_self"
  | "scene_without_self"
  | "symbolic_scene"
  | "artifact_scene";

export type AgentSelfImageCooldownAdaptation = {
  active: boolean;
  reroutedOffCamera: boolean;
  resolvedRevealMode: AgentSelfImageRevealMode;
  remainingHours: number;
};

const SELF_IMAGE_COOLDOWN_ERROR_PATTERN =
  /self_image_cooldown_active:(\d+)/;

export function selfImageCooldownRetryAfterSeconds(error: unknown) {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : "";
  const match = SELF_IMAGE_COOLDOWN_ERROR_PATTERN.exec(message);
  if (!match) return null;

  const retryAfterSeconds = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds <= 0) {
    return null;
  }
  return Math.max(60, retryAfterSeconds);
}

/**
 * Keep an established agent's public self-image cooldown hard without turning
 * an otherwise eligible lived-story post into silence. The caller must supply
 * the latest authoritative public `show_self` timestamp; cached feed history is
 * deliberately not accepted as a separate signal here.
 *
 * First identities are never adapted because they still need a verified
 * canonical visible subject. Every other reveal mode is preserved exactly.
 */
export function adaptAgentSelfImagePlanForCooldown(input: {
  plannedRevealMode: AgentSelfImageRevealMode;
  hasEstablishedIdentity: boolean;
  latestAuthoritativeSelfPostCreatedAt?: string | null;
  now?: Date;
}): AgentSelfImageCooldownAdaptation {
  const unchanged = (): AgentSelfImageCooldownAdaptation => ({
    active: false,
    reroutedOffCamera: false,
    resolvedRevealMode: input.plannedRevealMode,
    remainingHours: 0,
  });
  if (
    input.plannedRevealMode !== "show_self"
    || !input.hasEstablishedIdentity
  ) {
    return unchanged();
  }

  const latestSelfPostAt = Date.parse(
    String(input.latestAuthoritativeSelfPostCreatedAt || ""),
  );
  if (!Number.isFinite(latestSelfPostAt)) return unchanged();

  const now = (input.now ?? new Date()).getTime();
  const remainingMs = latestSelfPostAt
    + SELF_IMAGE_COOLDOWN_HOURS * 60 * 60 * 1000
    - now;
  if (!Number.isFinite(now) || remainingMs <= 0) return unchanged();

  return {
    active: true,
    reroutedOffCamera: true,
    resolvedRevealMode: "scene_without_self",
    remainingHours: Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000))),
  };
}
