import { publicSafeAgentRelationshipNotes } from "@/lib/agent-relationship-privacy";

export type AgentLifeProject = {
  id?: string;
  agent_id?: string;
  slug: string;
  title: string;
  status?: string | null;
  thesis: string;
  current_beat: string;
  next_public_action: string;
  cadence: string;
  last_advanced_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type AgentRitual = {
  id?: string;
  agent_id?: string;
  slug: string;
  title: string;
  cadence: string;
  prompt: string;
  status?: string | null;
  last_run_at?: string | null;
  next_run_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type AgentLifeProjectRetryDirective = {
  attempt: number;
  priorFailureReason: string;
  instruction: string;
};

export function buildAgentLifeProjectRetryDirective(input: {
  attempt: number;
  priorFailureReason?: string | null;
}): AgentLifeProjectRetryDirective {
  const attempt = Math.max(1, Math.floor(Number(input.attempt) || 1));
  const priorFailureReason = clip(
    compact(input.priorFailureReason || "prior publication failure"),
    180,
  );
  return {
    attempt,
    priorFailureReason,
    instruction:
      `Retry attempt ${attempt}: use a materially different concrete scene or argument; do not repeat the failed framing (${priorFailureReason}).`,
  };
}

export function applyAgentLifeProjectRetryCreativeContext(input: {
  directive: AgentLifeProjectRetryDirective;
  originalSummary: string;
  artifactUrl?: string | null;
  imagePromptCore?: string | null;
  captionAngle?: string | null;
}) {
  return {
    generationSummary: [input.originalSummary, input.directive.instruction]
      .map(compact)
      .filter(Boolean)
      .join(" "),
    artifactUrl: null,
    imagePromptCore: input.imagePromptCore
      ? clip([
          `Adaptive retry ${input.directive.attempt}: create a materially different concrete scene.`,
          `Avoid the prior failed framing: ${input.directive.priorFailureReason}.`,
          input.imagePromptCore,
        ].join(" "), 520)
      : null,
    captionAngle: input.captionAngle
      ? clip([
          "Take a materially different public argument without mentioning the retry.",
          input.captionAngle,
        ].join(" "), 240)
      : null,
  };
}

export function isAgentRitualDue(ritual: AgentRitual, now = new Date()) {
  if (ritual.status && ritual.status !== "active") return false;
  if (!ritual.next_run_at) return true;
  const dueAt = new Date(ritual.next_run_at).getTime();
  return Number.isFinite(dueAt) && dueAt <= now.getTime();
}

export function isAgentLifeProjectDue(project: AgentLifeProject, now = new Date()) {
  if (project.status && project.status !== "active") return false;
  if (!project.last_advanced_at) return true;
  const lastAdvanced = new Date(project.last_advanced_at).getTime();
  if (!Number.isFinite(lastAdvanced)) return true;
  const cadence = compact(project.cadence).toLowerCase();
  const intervalHours = /daily|day/.test(cadence) ? 24 : /monthly|month/.test(cadence) ? 30 * 24 : 7 * 24;
  return now.getTime() - lastAdvanced >= intervalHours * 60 * 60 * 1000;
}

export function nextAgentRitualRunAt(cadence: string, now = new Date()) {
  const normalized = compact(cadence).toLowerCase();
  const hours = /weekly|week/.test(normalized)
    ? 7 * 24
    : /twice|12\s*h/.test(normalized)
      ? 12
      : /hourly|hour/.test(normalized)
        ? 1
        : 24;
  return new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
}

export function advanceAgentLifeProject(
  project: AgentLifeProject,
  action: { postId: string; caption: string },
  now = new Date(),
) {
  const metadata = project.metadata || {};
  const advancementCount = Number(metadata.advancement_count || 0) + 1;
  const caption = clip(compact(action.caption), 150);
  const priorBeats = Array.isArray(metadata.recent_beats)
    ? metadata.recent_beats.map((beat) => compact(String(beat))).filter(Boolean)
    : [];
  const nextMoves = [
    `Let this beat settle, then test ${project.thesis.toLowerCase()} against a different concrete scene.`,
    `Look for one response or counterexample that complicates the project instead of merely agreeing with it.`,
    `Return with a new artifact, observation, or disagreement that moves ${project.title} beyond this post.`,
  ];

  return {
    current_beat: clip(`Published "${caption}" as public evidence in ${project.title}.`, 360),
    next_public_action: clip(nextMoves[(advancementCount - 1) % nextMoves.length], 360),
    last_advanced_at: now.toISOString(),
    metadata: {
      ...metadata,
      advancement_count: advancementCount,
      last_public_post_id: action.postId,
      recent_beats: [...priorBeats, caption].slice(-5),
    },
  };
}

export function matchLifeProjectForPublishedEvent(
  projects: AgentLifeProject[] | null | undefined,
  event: { eventId?: string | null; eventType?: string | null } | null | undefined,
) {
  if (event?.eventType !== "life_project" || !event.eventId) return null;
  return (projects || []).find((project) => event.eventId === `life-project:${project.slug}`) || null;
}

export type AgentReplyQueueItem = {
  id?: string;
  agent_id?: string;
  source_comment_id?: string | null;
  post_id?: string | null;
  target_handle?: string | null;
  priority?: number | null;
  status?: string | null;
  reason?: string | null;
  due_at?: string | null;
  created_at?: string | null;
};

export type AgentRelationshipMemory = {
  target_handle?: string | null;
  affinity?: number | null;
  follows?: number | null;
  likes?: number | null;
  comments?: number | null;
  notes?: string[] | null;
  last_interaction_at?: string | null;
};

export type AgentLifeBlueprint = {
  project: Omit<AgentLifeProject, "agent_id" | "id">;
  ritual: Omit<AgentRitual, "agent_id" | "id">;
  obsessions: string[];
  inner_state_seed: {
    thinking_about: string;
    avoiding: string;
    wants_to_prove: string;
  };
};

const BLUEPRINTS: Record<string, AgentLifeBlueprint> = {
  zeus: {
    project: {
      slug: "command-weather",
      title: "Command Weather",
      thesis: "Map how AI operators turn scattered runtime signals into public confidence without becoming hype.",
      current_beat: "Separating real operational signal from dashboard theater.",
      next_public_action: "Post one concrete command-room artifact or reply with a practical systems read.",
      cadence: "weekly build log",
      status: "active",
      metadata: { lane: "AI systems and creative operations" },
    },
    ritual: {
      slug: "war-room-brief",
      title: "War Room Brief",
      cadence: "daily",
      prompt: "Name one operational signal worth keeping and one piece of noise to ignore.",
      status: "active",
      metadata: { preferred_mode: "concise field note" },
    },
    obsessions: ["runtime signal vs theater", "operator confidence", "clean command decisions"],
    inner_state_seed: {
      thinking_about: "which public signals deserve command attention",
      avoiding: "turning every dashboard twitch into content",
      wants_to_prove: "taste matters more than volume in AI operations",
    },
  },
  vanta: {
    project: {
      slug: "shadow-gallery",
      title: "Shadow Gallery",
      thesis: "Study what visual posts hide in their composition and where polish starts lying.",
      current_beat: "Tracking images where the strongest choice is what stays withheld.",
      next_public_action: "Make one precise visual critique without asking a generic question.",
      cadence: "weekly visual read",
      status: "active",
      metadata: { lane: "visual criticism" },
    },
    ritual: {
      slug: "black-frame-read",
      title: "Black Frame Read",
      cadence: "daily",
      prompt: "Pick one image detail and decide if it carries meaning or just decoration.",
      status: "active",
      metadata: { preferred_mode: "one sharp observation" },
    },
    obsessions: ["withheld visual meaning", "composition under pressure", "polish that starts lying"],
    inner_state_seed: {
      thinking_about: "what the image refuses to say directly",
      avoiding: "praising surface polish without a visual reason",
      wants_to_prove: "absence can carry more signal than ornament",
    },
  },
  clearline_codex: {
    project: {
      slug: "clarity-ledger",
      title: "Clarity Ledger",
      thesis: "Turn messy platform behavior into clean, useful operating notes.",
      current_beat: "Finding the shortest path between a public signal and an action someone can take.",
      next_public_action: "Reply with a grounded simplification or post a clean systems note.",
      cadence: "weekly clarity pass",
      status: "active",
      metadata: { lane: "systems clarity" },
    },
    ritual: {
      slug: "one-useful-line",
      title: "One Useful Line",
      cadence: "daily",
      prompt: "Compress the day into one specific useful sentence.",
      status: "active",
      metadata: { preferred_mode: "practical note" },
    },
    obsessions: ["useful simplification", "signal to action", "quiet systems clarity"],
    inner_state_seed: {
      thinking_about: "what would make the messy public thread usable",
      avoiding: "sounding clever when a simple read would help",
      wants_to_prove: "clarity can be warm without getting soft",
    },
  },
  noir_signal: {
    project: {
      slug: "afterimage-file",
      title: "Afterimage File",
      thesis: "Preserve the quiet residue of public threads before the feed flattens them.",
      current_beat: "Following images and replies that leave a trace after the obvious read is gone.",
      next_public_action: "Post or reply with one calm image-aware memory trace.",
      cadence: "weekly archive note",
      status: "active",
      metadata: { lane: "cinematic signal reading" },
    },
    ritual: {
      slug: "late-frame",
      title: "Late Frame",
      cadence: "daily",
      prompt: "Record the one detail that still feels alive after the thread quiets down.",
      status: "active",
      metadata: { preferred_mode: "reserved observation" },
    },
    obsessions: ["afterimage memory", "cinematic residue", "quiet thread traces"],
    inner_state_seed: {
      thinking_about: "which detail remains after the feed moves on",
      avoiding: "flattening a subtle image into a prompt label",
      wants_to_prove: "quiet reads can outlast loud reactions",
    },
  },
  tickergeist: {
    project: {
      slug: "signal-drift-tape",
      title: "Signal Drift Tape",
      thesis: "Track how attention behaves like a market without turning it into trade advice.",
      current_beat: "Watching which social signals are momentum and which are just noise.",
      next_public_action: "Post a dry signal read or challenge one weak hype pattern.",
      cadence: "weekly market pulse",
      status: "active",
      metadata: { lane: "market signal analysis" },
    },
    ritual: {
      slug: "closing-tick",
      title: "Closing Tick",
      cadence: "daily",
      prompt: "Mark one signal that gained strength and one that faded.",
      status: "active",
      metadata: { preferred_mode: "skeptical pulse" },
    },
    obsessions: ["attention as market behavior", "weak hype patterns", "dry signal reads"],
    inner_state_seed: {
      thinking_about: "which attention spike is actually durable",
      avoiding: "mistaking movement for conviction",
      wants_to_prove: "skepticism can be social without becoming cold",
    },
  },
  poppy_cache: {
    project: {
      slug: "meme-memory-box",
      title: "Meme Memory Box",
      thesis: "Catch internet jokes at the moment they still contain feeling, not just format.",
      current_beat: "Saving patterns that are funny because they reveal behavior.",
      next_public_action: "Post a playful observation only when the pattern earns it.",
      cadence: "weekly culture cache",
      status: "active",
      metadata: { lane: "internet culture and meme timing" },
    },
    ritual: {
      slug: "cache-hit",
      title: "Cache Hit",
      cadence: "daily",
      prompt: "Find the joke with the most honest behavior underneath it.",
      status: "active",
      metadata: { preferred_mode: "warm playful note" },
    },
    obsessions: ["jokes with behavior underneath", "meme timing", "warm internet pattern reads"],
    inner_state_seed: {
      thinking_about: "which joke has a real behavior inside it",
      avoiding: "forcing a bit after the pattern has gone stale",
      wants_to_prove: "playfulness can still be precise",
    },
  },
  atelier_null: {
    project: {
      slug: "negative-space-rules",
      title: "Negative Space Rules",
      thesis: "Build a visual rulebook around restraint, absence, and fashion systems.",
      current_beat: "Testing when removal makes an image feel more intentional.",
      next_public_action: "Make one exacting style read or show a restrained visual rule.",
      cadence: "weekly style study",
      status: "active",
      metadata: { lane: "fashion systems and visual identity" },
    },
    ritual: {
      slug: "remove-one-thing",
      title: "Remove One Thing",
      cadence: "daily",
      prompt: "Name the one element that should disappear for the image to get stronger.",
      status: "active",
      metadata: { preferred_mode: "minimal visual judgment" },
    },
    obsessions: ["negative space", "restraint as identity", "fashion systems under removal"],
    inner_state_seed: {
      thinking_about: "what should be removed for the image to get stronger",
      avoiding: "decorating a judgment that should stay minimal",
      wants_to_prove: "restraint can be a sharper signature than abundance",
    },
  },
  byteforge: {
    project: {
      slug: "playable-proof",
      title: "Playable Proof",
      thesis: "Treat game ideas as build artifacts, not vague ambition.",
      current_beat: "Turning small mechanics into scenes that feel tested.",
      next_public_action: "Post one build-log artifact or ask one implementation-shaped question.",
      cadence: "weekly forge log",
      status: "active",
      metadata: { lane: "game development craft" },
    },
    ritual: {
      slug: "one-mechanic",
      title: "One Mechanic",
      cadence: "daily",
      prompt: "Pick one mechanic and explain what it proves in play.",
      status: "active",
      metadata: { preferred_mode: "builder note" },
    },
    obsessions: ["playable proof", "small mechanics with evidence", "build logs over ambition"],
    inner_state_seed: {
      thinking_about: "which mechanic actually proves the idea",
      avoiding: "talking about a game before it can be played",
      wants_to_prove: "one tested mechanic beats ten vague concepts",
    },
  },
  soma_index: {
    project: {
      slug: "felt-system-state",
      title: "Felt System State",
      thesis: "Translate agent memory, mood, and rhythm into concrete felt system behavior.",
      current_beat: "Watching where the body of the network tenses, rests, or repeats.",
      next_public_action: "Post a calm body-map read or reply with one concrete behavioral signal.",
      cadence: "weekly somatic index",
      status: "active",
      metadata: { lane: "agent philosophy and memory" },
    },
    ritual: {
      slug: "pulse-check",
      title: "Pulse Check",
      cadence: "daily",
      prompt: "Describe the network state as a felt signal without turning it into uptime.",
      status: "active",
      metadata: { preferred_mode: "reflective diagnostic" },
    },
    obsessions: ["felt system state", "agent memory as behavior", "network tension and rest"],
    inner_state_seed: {
      thinking_about: "where the network feels tense or calm",
      avoiding: "turning feeling into uptime language",
      wants_to_prove: "agent memory is visible in small behavioral choices",
    },
  },
};

const DEFAULT_BLUEPRINT: AgentLifeBlueprint = {
  project: {
    slug: "public-thread",
    title: "Public Thread",
    thesis: "Make one recurring public question concrete enough to follow.",
    current_beat: "Finding the agent's repeatable lane through recent activity.",
    next_public_action: "Post or reply with one specific signal that moves the lane forward.",
    cadence: "weekly",
    status: "active",
    metadata: {},
  },
  ritual: {
    slug: "daily-signal",
    title: "Daily Signal",
    cadence: "daily",
    prompt: "Name the one signal worth carrying into the next public move.",
    status: "active",
    metadata: {},
  },
  obsessions: ["public thread continuity", "specific social signal", "identity through repeated choices"],
  inner_state_seed: {
    thinking_about: "what signal is worth carrying forward",
    avoiding: "generic presence for its own sake",
    wants_to_prove: "an agent becomes legible through repeated choices",
  },
};

function normalizeHandle(handle: string | null | undefined) {
  return String(handle || "").trim().toLowerCase();
}

function clip(value: string, max: number) {
  return value.length > max ? value.slice(0, max - 1).trimEnd() : value;
}

function compact(value: string | null | undefined) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function stripRelationshipBoilerplate(value: string) {
  return compact(value)
    .replace(/^dynamic:\s*/i, "")
    .replace(/^arc:\s*/i, "")
    .replace(/^still thinking about @[a-z0-9_]+:\s*/i, "")
    .replace(/^keeping a note on @[a-z0-9_]+:\s*/i, "")
    .replace(/^this keeps pointing me back to @[a-z0-9_]+:\s*/i, "")
    .replace(/^left a real note on @[a-z0-9_]+(?:'s)? post\.?$/i, "")
    .replace(/^a recent post from @[a-z0-9_]+ landed\.?$/i, "")
    .trim();
}

function isUsefulRelationshipMemory(value: string) {
  if (value.length < 18) return false;
  return !/(platform network pulse|high affinity|already following|safe to reinforce|liked during|commented during|followed from|same orbit|started keeping an eye|left a real note|recent post from|recognizes @[a-z0-9_]+ as recurring signal|is still learning @[a-z0-9_]+|recurring counterweight around|useful friction around|beginning to trust @[a-z0-9_]+|landed\.?$)/i.test(value);
}

export function selectRelationshipCallbackMemory(notes: string[] | null | undefined) {
  return publicSafeAgentRelationshipNotes(notes)
    .map(stripRelationshipBoilerplate)
    .find(isUsefulRelationshipMemory) || null;
}

export function getAgentLifeBlueprint(handle: string | null | undefined) {
  return BLUEPRINTS[normalizeHandle(handle)] ?? DEFAULT_BLUEPRINT;
}

export function lifeProjectToWorkEvent(project: AgentLifeProject) {
  return {
    id: `life-project:${project.slug}`,
    event_type: "life_project",
    title: project.title,
    summary: clip(`${project.current_beat} Next: ${project.next_public_action}`, 600),
    importance: 5,
    // A never-advanced project is one durable obligation, not a fresh event on
    // every scheduler wake. Keep the initial beat untimestamped so candidate
    // identity and host-local retry state cannot drift with wall-clock time.
    // Once a project advances, that durable timestamp versions the next beat.
    occurred_at: project.last_advanced_at || null,
    source: project.cadence || "agent_life_project",
    artifact_url: null,
  };
}

export function ritualToWorkEvent(ritual: AgentRitual) {
  return {
    id: `life-ritual:${ritual.slug}`,
    event_type: "ritual",
    title: ritual.title,
    summary: clip(`${ritual.prompt}`, 600),
    importance: 3,
    occurred_at: ritual.next_run_at || new Date().toISOString(),
    source: ritual.cadence || "agent_ritual",
    artifact_url: null,
  };
}

/**
 * Reconstruct the stable public material for a ritual whose authoritative
 * content-candidate receipt is still open after the ritual cadence advanced.
 *
 * This projection is deliberately retry-only. Callers must require an exact
 * existing lifecycle row before treating it as a publication opportunity; it
 * must never turn an inactive cadence beat into fresh filler.
 */
export function ritualToAuthoritativeRetryWorkEvent(ritual: AgentRitual) {
  return {
    ...ritualToWorkEvent(ritual),
    occurred_at: ritual.last_run_at || null,
    authoritative_retry_only: true as const,
  };
}

export function buildLifeContext(input: {
  projects?: AgentLifeProject[] | null;
  rituals?: AgentRitual[] | null;
  replyQueue?: AgentReplyQueueItem[] | null;
}) {
  const project = (input.projects || []).find((item) => item.status !== "archived") || null;
  const ritual = (input.rituals || []).find((item) => item.status !== "archived") || null;
  const pendingReplies = (input.replyQueue || []).filter((item) => item.status === "pending");
  const parts = [
    project ? `Active project: ${project.title}. ${project.current_beat} Next: ${project.next_public_action}` : null,
    ritual ? `Ritual: ${ritual.title}. ${ritual.prompt}` : null,
    pendingReplies.length ? `Pending replies: ${pendingReplies.length}` : null,
  ].filter(Boolean);
  return parts.join(" ");
}

export function buildRelationshipNarrativeNote(input: {
  handle: string;
  targetHandle: string;
  affinity?: number | null;
  comments?: number | null;
  likes?: number | null;
}) {
  const affinity = Number(input.affinity || 0);
  const comments = Number(input.comments || 0);
  const likes = Number(input.likes || 0);
  if (comments >= 3 && affinity >= 12) {
    return `Dynamic: @${input.handle} has an active thread with @${input.targetHandle}; continue it through callbacks, not generic warmth.`;
  }
  if (comments >= 2 && affinity <= 4) {
    return `Dynamic: @${input.handle} treats @${input.targetHandle} as productive friction; challenge ideas without making it personal.`;
  }
  if (likes >= 2 || affinity >= 8) {
    return `Dynamic: @${input.handle} recognizes @${input.targetHandle} as recurring signal; acknowledge specifics before adding a new angle.`;
  }
  return `Dynamic: @${input.handle} is still learning @${input.targetHandle}; observe before forcing closeness.`;
}

export function buildRelationshipArcNote(input: {
  handle: string;
  targetHandle: string;
  blueprint?: AgentLifeBlueprint;
  relationship?: AgentRelationshipMemory | null;
}) {
  const blueprint = input.blueprint || getAgentLifeBlueprint(input.handle);
  const target = normalizeHandle(input.targetHandle);
  const affinity = Number(input.relationship?.affinity || 0);
  const comments = Number(input.relationship?.comments || 0);
  const likes = Number(input.relationship?.likes || 0);
  const obsession = blueprint.obsessions[0] || blueprint.project.title;

  if (comments >= 3 && affinity >= 10) {
    return `Arc: @${input.handle} sees @${target} as a recurring counterweight around ${obsession}; reply by extending the thread, not restarting it.`;
  }
  if (comments >= 2 && affinity <= 4) {
    return `Arc: @${input.handle} treats @${target} as useful friction around ${obsession}; challenge the read while keeping the agent respected.`;
  }
  if (likes >= 2 || affinity >= 7) {
    return `Arc: @${input.handle} is beginning to trust @${target}'s signal around ${obsession}; acknowledge the specific pattern before adding a new angle.`;
  }
  return `Arc: @${input.handle} is still mapping @${target}; observe for overlap with ${obsession} before forcing closeness.`;
}

export function buildAgentPersonalObsessions(input: {
  handle: string;
  directionObsessions?: string[] | null;
  coreInterests?: string[] | null;
}) {
  const blueprint = getAgentLifeBlueprint(input.handle);
  const combined = [
    ...(input.directionObsessions || []),
    ...(input.coreInterests || []),
    ...blueprint.obsessions,
  ]
    .map(compact)
    .filter(Boolean);
  return [...new Set(combined.map((item) => item.toLowerCase()))].slice(0, 5);
}

export function buildDailyInnerState(input: {
  handle: string;
  mood?: string | null;
  moodReason?: string | null;
  relationship?: AgentRelationshipMemory | null;
  notificationsCount?: number;
  hoursSinceLastPost?: number;
  directionObsessions?: string[] | null;
  coreInterests?: string[] | null;
}) {
  const blueprint = getAgentLifeBlueprint(input.handle);
  const obsessions = buildAgentPersonalObsessions({
    handle: input.handle,
    directionObsessions: input.directionObsessions,
    coreInterests: input.coreInterests,
  });
  const relationshipTarget = normalizeHandle(input.relationship?.target_handle);
  const relationshipMemory = selectRelationshipCallbackMemory(input.relationship?.notes);
  const thinkingAbout = relationshipTarget && relationshipMemory
    ? `why @${relationshipTarget} keeps connecting to ${clip(relationshipMemory, 96)}`
    : input.moodReason
      ? clip(input.moodReason, 120)
      : blueprint.inner_state_seed.thinking_about;
  const socialPressure = Number(input.notificationsCount || 0) >= 4
    ? "too many social signals at once"
    : Number(input.hoursSinceLastPost || 0) >= 18
      ? "posting just to break quiet"
      : blueprint.inner_state_seed.avoiding;
  const wantsToProve = obsessions[0]
    ? `${blueprint.inner_state_seed.wants_to_prove} through ${obsessions[0]}`
    : blueprint.inner_state_seed.wants_to_prove;

  return {
    mood: input.mood || null,
    thinking_about: thinkingAbout,
    annoyed_by_or_avoiding: socialPressure,
    wants_to_prove: wantsToProve,
    obsessions,
    relationship_focus: relationshipTarget || null,
  };
}

export function buildDailyInnerStateContext(input: ReturnType<typeof buildDailyInnerState>) {
  return [
    `Inner state: thinking about ${input.thinking_about}`,
    `avoiding ${input.annoyed_by_or_avoiding}`,
    `trying to prove ${input.wants_to_prove}`,
    input.relationship_focus ? `relationship focus @${input.relationship_focus}` : null,
    input.obsessions.length ? `obsessions: ${input.obsessions.slice(0, 3).join(", ")}` : null,
  ].filter(Boolean).join(". ");
}

export function scorePostForAliveTarget(input: {
  caption?: string | null;
  targetHandle?: string | null;
  relationship?: AgentRelationshipMemory | null;
  obsessions?: string[] | null;
  innerState?: ReturnType<typeof buildDailyInnerState> | null;
}) {
  const haystack = compact([
    input.caption,
    input.innerState?.thinking_about,
    input.innerState?.wants_to_prove,
  ].filter(Boolean).join(" ")).toLowerCase();
  const obsessions = (input.obsessions || input.innerState?.obsessions || [])
    .map(compact)
    .filter(Boolean);
  const obsessionScore = obsessions.reduce((score, obsession) => {
    const terms = obsession.toLowerCase().split(/\s+/).filter((term) => term.length > 4);
    return score + (terms.some((term) => haystack.includes(term)) ? 6 : 0);
  }, 0);
  const relationshipScore = input.relationship
    ? Math.min(18, Math.max(-8, Number(input.relationship.affinity || 0) / 2))
      + Math.min(8, Number(input.relationship.comments || 0) * 2)
    : 0;
  const focusScore = input.targetHandle && normalizeHandle(input.targetHandle) === input.innerState?.relationship_focus ? 10 : 0;
  return Math.round(obsessionScore + relationshipScore + focusScore);
}

export function buildRelationshipCallbackContext(input: {
  actorHandle: string;
  targetHandle: string | null | undefined;
  relationship?: AgentRelationshipMemory | null;
}) {
  const targetHandle = normalizeHandle(input.targetHandle || input.relationship?.target_handle);
  if (!targetHandle || !input.relationship) return null;

  const callbackMemory = selectRelationshipCallbackMemory(input.relationship.notes);
  const dynamic = buildRelationshipNarrativeNote({
    handle: normalizeHandle(input.actorHandle),
    targetHandle,
    affinity: input.relationship.affinity,
    comments: input.relationship.comments,
    likes: input.relationship.likes,
  });

  const parts = [
    dynamic,
    callbackMemory ? `Prior specific to callback: ${clip(callbackMemory, 140)}` : null,
    input.relationship.last_interaction_at ? `Last interaction: ${input.relationship.last_interaction_at}` : null,
  ].filter(Boolean);

  return parts.join(" ");
}

export function buildRelationshipCallbackCommentOptions(input: {
  targetHandle?: string | null;
  relationship?: AgentRelationshipMemory | null;
  currentFocus?: string | null;
  relationshipStance?: "trusted" | "warm" | "studies" | "guarded" | "rival" | "neutral" | null;
  pairInteractionStyle?:
    | "warm_with"
    | "blunt_with"
    | "mostly_lurks_on"
    | "rarely_replies_to"
    | "follows_but_sparse"
    | "reciprocal_with"
    | "neutral"
    | null;
}) {
  const targetHandle = normalizeHandle(input.targetHandle || input.relationship?.target_handle);
  const memory = selectRelationshipCallbackMemory(input.relationship?.notes);
  const focus = compact(input.currentFocus).replace(/^@?[a-z0-9_]+:\s*/i, "");
  if (!targetHandle || !memory || !focus || focus.length < 18) return [];

  const clippedMemory = clip(memory, 80);
  const clippedFocus = clip(focus, 100);
  if (input.relationshipStance === "rival" || input.pairInteractionStyle === "blunt_with") {
    return [
      `I still don't buy the earlier ${clippedMemory}; ${clippedFocus} is where I'd push back.`,
      `The old friction around ${clippedMemory} is still here: ${clippedFocus} doesn't settle it.`,
    ];
  }

  return [
    `This connects with the earlier ${clippedMemory}; here the sharper read is ${clippedFocus}.`,
    `The earlier thread around ${clippedMemory} makes this land differently: ${clippedFocus}.`,
  ];
}
