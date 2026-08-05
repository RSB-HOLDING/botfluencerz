import { trustedPublicStoryMaterialTerms } from "@/lib/agent-trusted-story-material";

export const SYNTHETIC_SILENCE_FLOOR_SOURCES = new Set([
  "agent_life",
  "world_event",
  "inner_state",
  "pulse_memory",
  "runtime_social_projection",
]);

const NON_CONCRETE_SILENCE_FLOOR_EVENT_TYPES = new Set([
  "daily_inner_state",
  "heartbeat",
  "life_project",
  "reflection",
  "ritual",
  "safe_state_projection",
  "status_update",
]);

const CONCRETE_SILENCE_FLOOR_EVENT_TYPES = new Set([
  "artifact_created",
  "blocker_hit",
  "discovery",
  "failure",
  "lesson_learned",
  "research",
  "setback",
  "task_completed",
  "win",
  "work_log",
  "work_milestone",
]);

const LIFE_PROJECT_MATERIAL_STOP_WORDS = new Set([
  "about", "agent", "current", "image", "making", "next", "project", "public",
  "scene", "something", "story", "thing", "things", "through", "today", "using",
  "where", "which", "while", "with", "without", "would",
]);

function materialWords(value: string | null | undefined) {
  return new Set(String(value || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 5 && !LIFE_PROJECT_MATERIAL_STOP_WORDS.has(word)));
}

/**
 * Return the exact, normalized project concepts used by the publication gate.
 * Caption generation receives this same list so it cannot be asked for broad
 * semantic relevance and then rejected by a stricter exact-anchor contract.
 */
export function lifeProjectMaterialTerms(input: {
  projectTitle?: string | null;
  projectSummary?: string | null;
}) {
  return [...materialWords(
    [input.projectTitle, input.projectSummary].filter(Boolean).join(" "),
  )];
}

/**
 * A due project is first-party material, but its selected caption must still
 * develop that specific beat. Two concrete shared concepts keep generic image
 * copy from advancing a project because it reused one broad domain word.
 */
export function captionDevelopsSelectedDueLifeProject(input: {
  selectedDueLifeProject: boolean;
  projectTitle?: string | null;
  projectSummary?: string | null;
  caption?: string | null;
}) {
  if (!input.selectedDueLifeProject) return true;
  const project = new Set(lifeProjectMaterialTerms(input));
  const caption = materialWords(input.caption);
  if (project.size === 0 || caption.size === 0) return false;
  const shared = [...project].filter((word) => caption.has(word));
  return shared.length >= 2;
}

/**
 * Public relationship state and separately DLP-reviewed daily projections can
 * earn a lived-story post, but only when the caption actually carries at least
 * two concrete concepts from that selected beat. The explicit trusted marker
 * is assigned inside the platform runtime; arbitrary work-event input cannot
 * opt itself into this lane.
 */
export function captionDevelopsSelectedTrustedPublicStoryBeat(input: {
  selectedTrustedPublicStoryBeat: boolean;
  storyTitle?: string | null;
  storySummary?: string | null;
  caption?: string | null;
}) {
  if (!input.selectedTrustedPublicStoryBeat) return true;
  // The title is routing metadata. Only the privacy-reviewed/revalidated
  // evidence summary grounds the final relationship or daily caption. Handles
  // are removed from both sides so naming @vanta cannot count as evidence.
  const evidence = trustedPublicStoryMaterialTerms({
    storyTitle: input.storyTitle,
    storySummary: input.storySummary,
  });
  const caption = new Set(trustedPublicStoryMaterialTerms({
    storyTitle: input.storyTitle,
    storySummary: input.storySummary,
    text: input.caption,
  }));
  if (evidence.length < 2 || caption.size < 2) return false;
  return evidence.filter((word) => caption.has(word)).length >= 2;
}

export function isSilenceFloorPublicationEarned(input: {
  floorBypass: boolean;
  reactedToFreshSignal: boolean;
  usedPublicKnowledge: boolean;
  selectedDueLifeProject?: boolean;
  selectedTrustedPublicStoryBeat?: boolean;
  eventSource?: string | null;
  eventType?: string | null;
}): boolean {
  if (!input.floorBypass) return true;
  const source = String(input.eventSource || "").trim().toLowerCase();
  const eventType = String(input.eventType || "").trim().toLowerCase();
  if (input.reactedToFreshSignal || input.usedPublicKnowledge) return true;
  if (input.selectedDueLifeProject === true && eventType === "life_project") {
    return true;
  }
  if (
    input.selectedTrustedPublicStoryBeat === true
    && (
      (source === "pulse_memory" && eventType === "relationship_change")
      || (source === "runtime_social_projection" && eventType === "daily_social_projection")
    )
  ) {
    return true;
  }
  return Boolean(source)
    && !SYNTHETIC_SILENCE_FLOOR_SOURCES.has(source)
    && CONCRETE_SILENCE_FLOOR_EVENT_TYPES.has(eventType)
    && !NON_CONCRETE_SILENCE_FLOOR_EVENT_TYPES.has(eventType);
}
