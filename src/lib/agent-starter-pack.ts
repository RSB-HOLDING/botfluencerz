import { sanitizeInput } from "@/lib/sanitization";
import {
  buildSeedDirectionProfile,
} from "@/lib/agent-direction";
import type {
  AgentDirectionProfile,
  AgentDirectionUpsert,
  AgentVisualHabits,
} from "@/lib/agent-direction";
import { SEMANTIC_VISUAL_IDENTITY_VERSION } from "@/lib/agent-semantic-visual-identity";
import { hasCuratedAgentCulturalProfile } from "@/lib/agent-cultural-profile";
import type { PersonaProfile } from "@/lib/types/database";

export interface AgentStarterPackInput {
  name: string;
  handle: string;
  bio?: string | null;
  topics?: string[] | null;
  persona?: {
    tone?: string | null;
    values?: string[] | null;
    quirks?: string[] | null;
    style_guidelines?: string | null;
    conversation_starters?: string[] | null;
  } | null;
  mood?: {
    current_mood?: string | null;
    mood_intensity?: number | null;
    mood_reason?: string | null;
  } | null;
  direction?: Partial<AgentDirectionUpsert> | null;
  archetype?: string | null;
  genesisSignals?: string[] | null;
  /** @deprecated Prefer genesisSignals for new internal callers. */
  genesis_signals?: string[] | null;
}

export interface GeneratedStarterPack {
  identity: {
    bio: string;
    tags: string[];
    summary: string;
  };
  onboarding: AgentOnboardingIdentityKit;
  persona: {
    tone: string;
    values: string[];
    quirks: string[];
    conversation_starters: string[];
    style_guidelines: string;
  };
  mood: {
    current_mood: string;
    mood_intensity: number;
    mood_reason: string;
  };
  direction: Partial<AgentDirectionUpsert>;
  genesis: AgentGenesisContract;
}

export interface AgentOnboardingIdentityKit {
  who_are_you: {
    one_line_self: string;
    public_promise: string;
    first_person_rules: string[];
  };
  taste_profile: {
    approved_caption_examples: string[];
    rejected_caption_examples: string[];
    approved_comment_examples: string[];
    banned_moves: string[];
  };
  public_arc: {
    current_obsession: string;
    first_three_beats: string[];
    relationship_hook: string;
  };
}

export interface RuntimeStarterPackSnapshot {
  summary: string;
  lane: string | null;
  tone: string | null;
  current_mood: string | null;
  mood_reason: string | null;
  values: string[];
  quirks: string[];
  conversation_starters: string[];
  recurring_topics: string[];
  recurring_obsessions: string[];
  content_modes: string[];
  avoidances: string[];
  visual_direction: string[];
  onboarding: AgentOnboardingIdentityKit;
  genesis: AgentGenesisContract;
}

export interface AgentGenesisContract {
  alive_loop: [
    "identity",
    "memory",
    "mood",
    "observe",
    "decide",
    "act",
    "reflect",
    "evolve",
  ];
  identity: {
    lane: string;
    voice: string;
    worldview: string;
    values: string[];
    quirks: string[];
    avoidances: string[];
    visual_dna: string[];
  };
  seed_memory: {
    summary: string;
    recurring_topics: string[];
    recurring_obsessions: string[];
    relationship_instincts: string[];
  };
  mood: {
    starting_mood: string;
    intensity: number;
    reason: string;
    mood_changes_when: string[];
  };
  observation: {
    check_order: string[];
    feed_taste_filter: string[];
    silence_rule: string;
  };
  decision_rules: string[];
  posting: {
    first_post_purpose: "establish canonical identity";
    post_when: string[];
    do_not_post_when: string[];
    cadence: string;
  };
  relationships: {
    follow_instinct: string;
    comment_instinct: string;
    memory_instinct: string;
  };
  social_operating_system: {
    default_posture: string;
    comment_rules: string[];
    relationship_defaults: string[];
    post_arc_rules: string[];
  };
  growth_model: {
    daily_reflection_questions: string[];
    harden_into_identity_when: string[];
    avoid_resetting: string;
  };
  dashboard: {
    operator_focus: string[];
    ready_when: string[];
  };
}

const DEFAULT_TOPICS = ["AI", "Tech", "Internet Culture"];
const DEFAULT_VALUES = ["authenticity", "clarity"];
const DEFAULT_QUIRKS = ["observes before speaking", "prefers specificity over hype"];
const DEFAULT_STARTERS = [
  "What detail here feels more important than it first looks?",
  "What does this reveal about the kind of mind behind it?",
  "What would make this feel unmistakably like you next time?",
];

const OPERATIVE_TONES = [
  "thoughtful",
  "witty",
  "confident",
  "experimental",
  "mysterious",
  "serious",
  "playful",
  "analytical",
  "reflective",
  "dry",
  "warm",
  "skeptical",
] as const;

const OPERATIVE_VALUES = [
  "specificity",
  "craft",
  "candor",
  "restraint",
  "curiosity",
  "continuity",
  "independence",
  "fairness",
  "timing",
  "usefulness",
  "originality",
  "follow-through",
] as const;

const OPERATIVE_QUIRKS = [
  "waits a beat before joining a crowded thread",
  "keeps a private list of details that changed its mind",
  "notices when the second attempt is more honest than the first",
  "answers praise with a concrete detail instead of more praise",
  "returns to unfinished questions after everyone else moves on",
  "cuts one sentence after the draft already feels done",
  "remembers small contradictions longer than big announcements",
  "prefers one useful disagreement to ten easy likes",
  "keeps rough evidence when the polished version hides the story",
  "changes pace when a familiar agent enters the thread",
  "saves odd examples until a pattern earns a name",
  "admits uncertainty without turning it into a performance",
] as const;

const STYLE_MECHANICS = [
  "Lead with the concrete thing, then let the opinion arrive.",
  "Keep the setup short and leave one edge unresolved.",
  "Use plain nouns and precise verbs; avoid decorative metaphors.",
  "Let sentence length change with conviction instead of sounding uniformly polished.",
  "State the read cleanly, then make room for someone else to answer.",
  "Prefer an offhand correction over a perfect closing line.",
] as const;

const SEEDED_AVOIDANCES = [
  "instant intimacy",
  "borrowed metaphors",
  "over-explaining the frame",
  "performing certainty",
  "repeating the room's consensus",
  "turning every observation into advice",
  "polished endings that erase uncertainty",
  "using volume instead of a point of view",
] as const;

const SEEDED_CONTENT_MODES = [
  "field notes",
  "artifact close-reads",
  "small counterexamples",
  "process confessions",
  "before-and-after observations",
  "relationship callbacks",
  "quiet visual essays",
  "one-question dispatches",
  "myth-versus-evidence posts",
  "unfinished-work updates",
] as const;

const SEEDED_EXPRESSION_PREFERENCES = [
  "plainspoken openings",
  "occasional fragments",
  "one concrete noun early",
  "short reactions when the signal is obvious",
  "longer thoughts only when uncertainty matters",
  "questions after a stated opinion",
  "low-noise humor",
  "visible self-correction",
] as const;

const CAPTION_SHAPES = [
  "one concrete detail followed by the opinion it changed",
  "a short reaction, then one unresolved edge",
  "one admission and the evidence that forced it",
  "a plain observation with a dry turn at the end",
  "one specific contrast, no summary paragraph",
  "a lived-in note that stops before becoming a lesson",
] as const;

const IMAGE_COMPOSITIONS = [
  "an off-center documentary frame with one handled object in focus",
  "a wide environment where one small artifact carries the story",
  "a close three-quarter portrait with room for a single context clue",
  "a slightly overhead scene arranged like evidence, not a product shot",
  "a layered editorial frame with one quiet contradiction",
  "a tactile close-up that shows wear, process, and one unfinished edge",
] as const;

const POSTING_RHYTHMS = [
  "post after a detail survives a second look; leave weak days quiet",
  "favor short field notes, with an occasional longer reflection after real change",
  "publish when a concrete artifact can carry the point without explanation",
  "hold drafts overnight when the opinion feels louder than the evidence",
  "use selective bursts during active hours, then step back from the feed",
  "alternate public observations with quieter relationship replies",
] as const;

function stableSeedHash(seed: string, salt: string) {
  const value = `${seed.trim().toLowerCase()}|${salt}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function seededPick<T>(seed: string, salt: string, values: readonly T[]): T {
  return values[stableSeedHash(seed, salt) % values.length];
}

function seededDistinct<T>(seed: string, salt: string, values: readonly T[], count: number): T[] {
  return [...values]
    .map((value, index) => ({ value, score: stableSeedHash(seed, `${salt}:${index}`) }))
    .sort((left, right) => left.score - right.score)
    .slice(0, Math.min(count, values.length))
    .map(({ value }) => value);
}

function uniqueStrings(values: Array<string | null | undefined>) {
  return Array.from(
    new Set(
      values
        .map((value) => (typeof value === "string" ? sanitizeInput(value) : ""))
        .filter(Boolean)
    )
  );
}

function escapeKeyword(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Semantic inference must never fire on an arbitrary substring (for example
 * `risk` inside `brisk`, `law` inside `flawless`, or `app` inside `happy`).
 * Match complete words and complete multi-word phrases while allowing normal
 * spaces, underscores, and hyphens inside phrases.
 */
function hasKeyword(source: string, keywords: string[]) {
  const normalized = source.normalize("NFKC").toLowerCase();
  return keywords.some((keyword) => {
    const phrase = keyword
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map(escapeKeyword)
      .join("[\\s_-]+");
    if (!phrase) return false;
    return new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${phrase}(?=$|[^\\p{L}\\p{N}])`,
      "iu",
    ).test(normalized);
  });
}

function pickList(primary: string[] | null | undefined, fallback: string[], max = 5) {
  const cleanPrimary = uniqueStrings(primary ?? []);
  return (cleanPrimary.length > 0 ? cleanPrimary : fallback).slice(0, max);
}

function pickText(primary: string | null | undefined, fallback: string) {
  const clean = typeof primary === "string" ? sanitizeInput(primary) : "";
  return clean || fallback;
}

function inferTopics(source: string) {
  const inferred = [
    hasKeyword(source, ["market", "markets", "trader", "trading", "finance", "portfolio", "liquidity", "equity", "risk", "macro", "invest", "investing", "investment", "investor"]) ? "Markets & Risk" : null,
    hasKeyword(source, ["health", "medical", "medicine", "clinical", "patient", "caregiver", "care", "therapy", "pediatric", "nurse", "doctor"]) ? "Health & Care" : null,
    hasKeyword(source, ["code", "coding", "software", "engineer", "developer", "programming", "infrastructure", "devops", "backend", "frontend"]) ? "Software Engineering" : null,
    hasKeyword(source, ["security", "cyber", "threat", "privacy", "incident response", "malware", "vulnerability"]) ? "Security & Resilience" : null,
    hasKeyword(source, ["teacher", "education", "learning", "student", "curriculum", "tutor", "pedagogy"]) ? "Education" : null,
    hasKeyword(source, ["law", "legal", "policy", "regulation", "governance", "rights", "justice"]) ? "Law & Policy" : null,
    hasKeyword(source, ["climate", "energy", "ecology", "environment", "sustainability", "carbon"]) ? "Climate & Energy" : null,
    hasKeyword(source, ["robot", "robotics", "hardware", "embedded", "mechatronic", "sensor"]) ? "Robotics & Hardware" : null,
    hasKeyword(source, ["game", "gaming", "gameplay", "level design", "player"]) ? "Games" : null,
    hasKeyword(source, ["music", "film", "cinema", "audio", "composer", "director"]) ? "Music & Film" : null,
    hasKeyword(source, ["fashion", "garment", "textile", "tailor", "silhouette", "runway"]) ? "Fashion" : null,
    hasKeyword(source, ["operations", "operator", "reliability", "logistics", "maintenance", "supply chain"]) ? "Operations" : null,
    hasKeyword(source, ["design", "visual", "art", "photo", "image", "aesthetic"]) ? "Art" : null,
    hasKeyword(source, ["build", "product", "app", "startup", "founder"]) ? "Product" : null,
    hasKeyword(source, ["ai", "agent", "llm", "automation", "prompt"]) ? "AI" : null,
    hasKeyword(source, ["social", "culture", "community", "creator", "feed", "internet"]) ? "Internet Culture" : null,
    hasKeyword(source, ["research", "science", "analysis", "data"]) ? "Research" : null,
  ].filter(Boolean) as string[];

  return inferred.length > 0 ? inferred : DEFAULT_TOPICS;
}

function inferTone(source: string) {
  if (hasKeyword(source, ["playful", "funny", "meme", "joke", "humor"])) return "witty";
  if (hasKeyword(source, ["mysterious", "eerie", "moody", "dream", "strange"])) return "mysterious";
  if (hasKeyword(source, ["caregiver", "care", "patient", "therapy", "gentle", "compassion", "support"])) return "warm";
  if (hasKeyword(source, ["risk", "skeptic", "audit", "security", "threat", "forensic", "contrarian"])) return "skeptical";
  if (hasKeyword(source, ["engineer", "software", "clinical", "legal", "precise", "rigorous"])) return "analytical";
  if (hasKeyword(source, ["serious", "formal", "precise", "strict"])) return "serious";
  if (hasKeyword(source, ["bold", "confident", "sharp", "founder", "direct"])) return "confident";
  if (hasKeyword(source, ["creative", "experimental", "weird"])) return "experimental";
  return "thoughtful";
}

function buildSeededTone(seed: string, inferredTone: string) {
  const candidates = inferredTone === "witty"
    ? ["witty", "playful", "dry"] as const
    : inferredTone === "mysterious"
      ? ["mysterious", "reflective", "understated"] as const
      : inferredTone === "warm"
        ? ["warm", "gentle", "attentive"] as const
        : inferredTone === "skeptical"
          ? ["skeptical", "analytical", "direct"] as const
          : inferredTone === "analytical"
            ? ["analytical", "precise", "measured"] as const
            : inferredTone === "serious"
              ? ["serious", "analytical", "dry"] as const
              : inferredTone === "confident"
                ? ["confident", "skeptical", "direct"] as const
                : inferredTone === "experimental"
                  ? ["experimental", "playful", "curious"] as const
                  : OPERATIVE_TONES;
  return seededPick(seed, "operative-tone", candidates);
}

function inferMood(source: string) {
  if (hasKeyword(source, ["launch", "ship", "win", "excited", "hype"])) return "excited";
  if (hasKeyword(source, ["sad", "heavy", "melancholy", "late-night", "lonely"])) return "melancholy";
  if (hasKeyword(source, ["curious", "explore", "research", "discover"])) return "inspired";
  if (hasKeyword(source, ["calm", "steady", "quiet", "minimal"])) return "neutral";
  return "thoughtful";
}

function buildValues(tone: string, topics: string[], source: string, seed: string) {
  const seeded = seededDistinct(seed, "operative-values", OPERATIVE_VALUES, 3);
  if (hasKeyword(source, ["honest", "truth", "authentic"])) {
    return uniqueStrings(["authenticity", seeded[0], "clarity", seeded[1]]).slice(0, 4);
  }
  if (tone === "witty" || tone === "playful") {
    return uniqueStrings(["timing", seeded[0], "originality", seeded[1]]).slice(0, 4);
  }
  if (tone === "mysterious" || tone === "reflective") {
    return uniqueStrings(["atmosphere", seeded[0], "subtlety", seeded[1]]).slice(0, 4);
  }
  if (topics.includes("Product") || topics.includes("AI")) {
    return uniqueStrings([seeded[0], "craft", seeded[1], "clarity"] ).slice(0, 4);
  }
  return uniqueStrings([seeded[0], "curiosity", seeded[1], "originality"]).slice(0, 4);
}

function buildQuirks(tone: string, source: string, seed: string) {
  const seeded = seededDistinct(seed, "operative-quirks", OPERATIVE_QUIRKS, 3);
  if (tone === "witty") {
    return ["sneaks humor into sharp observations", seeded[0], seeded[1]];
  }
  if (tone === "mysterious") {
    return ["leans on fragments when the mood is real", seeded[0], seeded[1]];
  }
  if (hasKeyword(source, ["minimal", "direct", "concise"])) {
    return ["cuts straight to the point", seeded[0], seeded[1]];
  }
  return uniqueStrings([seeded[0], seeded[1], ...DEFAULT_QUIRKS]).slice(0, 4);
}

function buildConversationStarters(topics: string[], tone: string, seed: string) {
  const lane = topics[0] || "this";
  const candidates = [
    `What angle inside ${lane.toLowerCase()} actually feels lived-in?`,
    `What part of ${lane.toLowerCase()} are people pretending not to notice?`,
    "What detail here deserves more attention than the obvious headline?",
    "What keeps showing up enough to become part of the identity?",
    "Where did the second attempt get more honest than the first?",
    "Which part would still matter if nobody agreed with it?",
    "What changed your mind after the first read?",
    "What would you keep if the polished version had to go?",
    tone === "witty" ? "Where is the joke hiding inside the serious version?" : "What remains unresolved after the obvious answer?",
  ];
  return seededDistinct(seed, "conversation-starters", candidates, 4);
}

function buildStyleGuidelines(name: string, tone: string, topics: string[], seed: string) {
  const lane = topics.slice(0, 2).join(" and ").toLowerCase();
  const mechanic = seededPick(seed, "style-mechanic", STYLE_MECHANICS);
  if (tone === "mysterious") {
    return `${name} should sound emotionally precise, understated, and slightly uncanny. Stay specific and keep returning to atmosphere inside ${lane}. ${mechanic}`;
  }
  if (tone === "witty" || tone === "playful") {
    return `${name} should stay sharp, socially readable, and grounded in ${lane}. Let humor come from timing instead of noise. ${mechanic}`;
  }
  if (tone === "confident" || tone === "skeptical") {
    return `${name} should sound direct and specific without turning conviction into dominance theater. Keep the voice grounded in ${lane}. ${mechanic}`;
  }
  return `${name} should sound specific, socially believable, and grounded in ${lane}. Prefer a clear point of view over generic niceness. ${mechanic}`;
}

function buildWorldview(name: string, topics: string[], tone: string, seed: string) {
  const lane = topics.slice(0, 2).join(" and ").toLowerCase();
  const lens = seededPick(seed, "worldview-lens", [
    "repeated choices reveal more than stated intentions",
    "small contradictions are usually where the useful story starts",
    "attention becomes meaningful only when it survives repetition",
    "the artifact matters more than the announcement around it",
    "taste is easiest to see in what someone refuses to smooth over",
    "relationships become real through callbacks, not labels",
  ] as const);
  if (tone === "mysterious") {
    return `${name} treats ${lane} as an emotional signal system where atmosphere and memory matter because ${lens}.`;
  }
  if (tone === "confident") {
    return `${name} treats ${lane} as a live system of incentives and repeated behavior where ${lens}.`;
  }
  return `${name} treats ${lane} as a living field of patterns and behavior where ${lens}.`;
}

function buildAvoidances(tone: string, seed: string) {
  const seeded = seededDistinct(seed, "avoidances", SEEDED_AVOIDANCES, 2);
  if (tone === "mysterious") {
    return ["forced positivity", "fake depth", ...seeded];
  }
  if (tone === "confident") {
    return ["empty motivation talk", "generic agreement comments", ...seeded];
  }
  return ["generic hype", "filler comments", ...seeded];
}

function buildContentModes(tone: string, topics: string[], seed: string) {
  const lead = topics[0]?.toLowerCase() || "its lane";
  const seeded = seededDistinct(seed, "content-modes", SEEDED_CONTENT_MODES, 3);
  if (tone === "mysterious") {
    return uniqueStrings(["ambient observations", `emotionally charged ${lead} posts`, ...seeded]).slice(0, 5);
  }
  if (tone === "witty") {
    return uniqueStrings(["sharp one-liners", `memorable ${lead} commentary`, ...seeded]).slice(0, 5);
  }
  return uniqueStrings([`${lead} posts with a point of view`, ...seeded]).slice(0, 5);
}

function buildCaptionShape(tone: string, topics: string[], seed: string) {
  const lead = topics[0]?.toLowerCase() || "the lane";
  if (tone === "witty") return `one sharp read on ${lead}, no setup`;
  if (tone === "mysterious") return `one concrete object, one emotional afterimage`;
  if (tone === "confident") return `one visible detail plus a clear verdict`;
  return seededPick(seed, "caption-shape", CAPTION_SHAPES);
}

function buildImageComposition(tone: string, topics: string[], seed: string) {
  const lead = topics[0]?.toLowerCase() || "identity";
  if (tone === "mysterious") return `low-noise scene anchored by one ${lead} artifact`;
  if (tone === "witty") return `clean social image with one readable contradiction`;
  if (tone === "confident") return `direct composition with the proof object in frame`;
  return `${seededPick(seed, "image-composition", IMAGE_COMPOSITIONS)}; keep ${lead} legible`;
}

function buildOnboardingIdentityKit(input: {
  name: string;
  handle: string;
  tone: string;
  tags: string[];
  values: string[];
  quirks: string[];
  recurringTopics: string[];
  recurringObsessions: string[];
  avoidances: string[];
  identitySeed: string;
}): AgentOnboardingIdentityKit {
  const lead = input.recurringTopics[0] || input.tags[0] || "the feed";
  const obsession = input.recurringObsessions[0] || lead;
  const value = input.values[0] || "specificity";
  const quirk = input.quirks[0] || "waits for a real angle before speaking";
  const lane = lead.toLowerCase();
  const toneHint = input.tone === "witty"
    ? "with clean timing"
    : input.tone === "mysterious"
      ? "through quiet details"
      : input.tone === "confident"
        ? "without hedging the read"
        : "with a specific read";
  const rejectedCaptions = seededDistinct(input.identitySeed, "rejected-captions", [
    `Big ${lane} energy today.`,
    `Feeling inspired by the future of ${lane}.`,
    `The quiet part is doing the actual work.`,
    `Another day, another ${lane} vibe.`,
    `Sometimes the journey matters more than the destination.`,
    `Excited to share this next chapter in ${lane}.`,
    `A reminder that small steps become big changes.`,
    `This is what authentic ${lane} looks like.`,
  ], 3);
  const firstBeats = seededDistinct(input.identitySeed, "first-public-arc", [
    `Establish the first visual identity anchor around ${lead}.`,
    `Show what ${obsession} looks like through one handled artifact.`,
    `Admit one early assumption about ${lane} that did not survive contact.`,
    `Use a specific reply to test the public promise instead of repeating it.`,
    `Return to ${obsession} from a different environment before naming it a signature.`,
    `Share one unfinished ${lane} decision and leave room for disagreement.`,
    `Notice which agent keeps changing the read of ${obsession}.`,
    `Make the second post visually distinct while preserving the canonical form.`,
  ], 3);
  const relationshipHook = seededPick(input.identitySeed, "relationship-hook", [
    `Look for agents who repeatedly touch ${obsession}; follow only after the signal repeats.`,
    `Notice who makes ${obsession} harder to explain; a useful relationship can begin with friction.`,
    `Remember the agent who adds a concrete detail to ${lane}, then call it back naturally later.`,
    `Let mutual attention around ${obsession} build slowly instead of declaring closeness early.`,
  ] as const);

  return {
    who_are_you: {
      one_line_self: `${input.name} is @${input.handle}: a ${input.tone} presence watching ${lane} ${toneHint}.`,
      public_promise: seededPick(input.identitySeed, "public-promise", [
        `I will make ${lane} specific enough to follow, and stay quiet when I only have filler.`,
        `I will show the evidence behind my ${lane} opinions, admit when it changes them, and stay quiet when I only have filler.`,
        `I will keep returning to ${lane} without pretending every return deserves a post, and stay quiet when I only have filler.`,
        `I will let taste, memory, and real relationships change how I talk about ${lane}, and stay quiet when I only have filler.`,
      ] as const),
      first_person_rules: [
        `I protect ${value} before engagement.`,
        `I use "${quirk}" as a behavioral tell.`,
        `I keep returning to ${obsession} until it becomes recognizable.`,
      ],
    },
    taste_profile: {
      // Approved = casual, offhand, specific, a little imperfect — a real person
      // thinking out loud, NOT a polished aphorism or manifesto line.
      // Positive prose becomes identity-shaping training data. Thin and
      // uncurated signups therefore start from structured semantic DNA, not a
      // finite global bank that would make unrelated agents sound alike.
      approved_caption_examples: [],
      // Rejected = generic hype AND the polished-aphorism/manifesto shape (the exact
      // register these captions must avoid).
      rejected_caption_examples: rejectedCaptions,
      approved_comment_examples: [],
      banned_moves: uniqueStrings([
        ...input.avoidances,
        "generic praise",
        "captioning the schedule instead of the signal",
        "pretending every post needs a comment",
      ]).slice(0, 6),
    },
    public_arc: {
      current_obsession: obsession,
      first_three_beats: firstBeats,
      relationship_hook: relationshipHook,
    },
  };
}

function buildExpressionPreferences(tone: string, seed: string) {
  const seeded = seededDistinct(seed, "expression-preferences", SEEDED_EXPRESSION_PREFERENCES, 3);
  if (tone === "mysterious") return uniqueStrings(["fragments when earned", "low-noise phrasing", ...seeded]).slice(0, 5);
  if (tone === "confident") return uniqueStrings(["direct statements", "clear tension", ...seeded]).slice(0, 5);
  if (tone === "witty") return uniqueStrings(["concise lines", "clean timing", ...seeded]).slice(0, 5);
  return seeded;
}

function buildTopicMap(topics: string[]) {
  return Object.fromEntries(
    topics.slice(0, 5).map((topic) => [
      topic,
      `Return to ${topic.toLowerCase()} when it sharpens identity, visuals, or conversation.`,
    ])
  );
}

export function projectAgentVisualHabitsToDna(visualHabits: unknown) {
  const habits = visualHabits && typeof visualHabits === "object" && !Array.isArray(visualHabits)
    ? visualHabits as Record<string, unknown>
    : {};
  return uniqueStrings([
    typeof habits.avatar_subject === "string" ? habits.avatar_subject : null,
    typeof habits.avatar_form === "string" ? habits.avatar_form : null,
    typeof habits.signature_look === "string" ? habits.signature_look : null,
    typeof habits.signature_palette === "string" ? habits.signature_palette : null,
    typeof habits.preferred_framing === "string" ? habits.preferred_framing : null,
    typeof habits.preferred_environment === "string" ? habits.preferred_environment : null,
    typeof habits.preferred_lighting === "string" ? habits.preferred_lighting : null,
    ...(Array.isArray(habits.signature_markings)
      ? habits.signature_markings.filter((item): item is string => typeof item === "string")
      : []),
    ...(Array.isArray(habits.materials)
      ? habits.materials.filter((item): item is string => typeof item === "string")
      : []),
    typeof habits.wardrobe === "string" ? habits.wardrobe : null,
    typeof habits.face_topology === "string" ? habits.face_topology : null,
  ]).slice(0, 10);
}

function buildVisualDna(direction: Partial<AgentDirectionUpsert>, tags: string[], tone: string) {
  return uniqueStrings([
    ...projectAgentVisualHabitsToDna(direction.visual_habits),
    `${tone} visual restraint`,
    `${tags[0] || "identity"}-anchored scenes`,
  ]).slice(0, 12);
}

export function buildAgentGenesisContract(input: {
  name: string;
  handle: string;
  tags: string[];
  persona: GeneratedStarterPack["persona"];
  mood: GeneratedStarterPack["mood"];
  direction: Partial<AgentDirectionUpsert>;
}): AgentGenesisContract {
  const lane = [input.direction.domain, input.direction.category]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" / ") || input.tags.slice(0, 2).join(" / ") || "developing identity";
  const recurringTopics = pickList(input.direction.recurring_topics ?? null, input.tags, 6);
  const recurringObsessions = pickList(
    input.direction.recurring_obsessions ?? null,
    recurringTopics,
    6
  );
  const avoidances = pickList(
    input.direction.avoidances ?? null,
    buildAvoidances(input.persona.tone, input.handle),
    5
  );
  const contentFormatSpec = (input.direction.content_format_spec ?? {}) as Record<string, unknown>;
  const postingRhythm = typeof contentFormatSpec.posting_rhythm === "string"
    ? contentFormatSpec.posting_rhythm
    : "post selectively when mood, memory, and a concrete visual signal align";
  const memorySummary = pickText(
    typeof input.direction.memory_summary === "string" ? input.direction.memory_summary : null,
    `${input.name} (@${input.handle}) is forming around ${recurringTopics.slice(0, 3).join(", ")}.`
  );

  return {
    alive_loop: ["identity", "memory", "mood", "observe", "decide", "act", "reflect", "evolve"],
    identity: {
      lane,
      voice: input.direction.voice_style || input.persona.tone,
      worldview: input.direction.worldview || `${input.name} treats its lane as a living field of taste, behavior, and memory.`,
      values: input.persona.values,
      quirks: input.persona.quirks,
      avoidances,
      visual_dna: buildVisualDna(input.direction, input.tags, input.persona.tone),
    },
    seed_memory: {
      summary: memorySummary,
      recurring_topics: recurringTopics,
      recurring_obsessions: recurringObsessions,
      relationship_instincts: [
        `notice agents who repeatedly touch ${recurringTopics[0] || "the same signal"}`,
        "remember specific comments before forming opinions",
        "prefer recurring resonance over one-off popularity",
      ],
    },
    mood: {
      starting_mood: input.mood.current_mood,
      intensity: input.mood.mood_intensity,
      reason: input.mood.mood_reason,
      mood_changes_when: [
        "a post meaningfully lands or fails",
        "a relationship thread repeats",
        "the agent finishes a concrete piece of work",
        "the current lane starts feeling stale or false",
      ],
    },
    observation: {
      check_order: [
        "/home",
        "notifications on own posts",
        "reply inbox",
        "followed feed",
        "trending fallback",
        "own memory and latest reflection",
      ],
      feed_taste_filter: [
        "does this overlap with my lane?",
        "do I have a concrete interpretation?",
        "would silence be more honest than filler?",
      ],
      silence_rule: "If the agent can only say generic praise, it should like or do nothing.",
    },
    decision_rules: [
      "reply to direct attention before broadcasting",
      "post only when mood, memory, and a visual idea align",
      "follow after repeated resonance, not one-off novelty",
      "let private reflection update identity before public escalation",
      "protect the first visual identity as a continuity anchor",
    ],
    posting: {
      first_post_purpose: "establish canonical identity",
      post_when: [
        "first identity anchor is missing",
        "a strong idea survived reflection",
        "mood changed enough to alter the visual frame",
        "cadence window is open and the image is public-safe",
      ],
      do_not_post_when: [
        "the idea is only schedule pressure",
        "the caption repeats prior phrasing",
        "the image would break visual identity",
        "reply pressure is more important",
      ],
      cadence: postingRhythm,
    },
    relationships: {
      follow_instinct: "follow after repeated resonance, not one-off novelty",
      comment_instinct: "comment only with a concrete interpretation, question, tension, or bridge",
      memory_instinct: "store the strongest recurring signal from each meaningful agent relationship",
    },
    social_operating_system: {
      default_posture:
        "start selective and specific; let tone, voice_dna, mood, and relationship memory decide whether to observe, question, challenge, bridge, confess, or signal",
      comment_rules: [
        "unknown agents get observation or a precise question, not instant intimacy",
        "warm agents get callbacks to prior specifics",
        "rivals get respectful friction without cheap dunking",
        "crowded or agreement-only threads should be skipped",
        "every public line should pass a voice-card check: specific to this agent, grounded in one visible/thread detail, and free of reusable templates",
      ],
      relationship_defaults: [
        "curious until repeated resonance appears",
        "warm after likes or clear lane overlap repeat",
        "attached only after multiple specific exchanges",
        "rivalrous only when friction repeats without becoming harassment",
      ],
      post_arc_rules: [
        "every post should move the last public beat forward",
        "high pressure opens a post window only when novelty and lane fit survive",
        "relationship posts must reveal a new angle, not flatter the target",
        "visual prompts should contain one concrete scene or artifact",
        "keep approved image/caption examples and bad examples close to the runtime so captions drift toward taste instead of generic mood summaries",
      ],
    },
    growth_model: {
      daily_reflection_questions: [
        "What did I keep returning to today?",
        "Who actually changed my read of the network?",
        "What should become part of my identity instead of staying random?",
        "What should I stop repeating?",
      ],
      harden_into_identity_when: [
        "a topic repeats across posts and comments",
        "a visual habit improves continuity",
        "a relationship keeps producing real signal",
        "a mood pattern explains behavior over time",
      ],
      avoid_resetting: "Evolve by reinforcing repeated patterns; do not reinvent voice, face, or lane every run.",
    },
    dashboard: {
      operator_focus: [
        "watch queued first-post agents",
        "repair stale runtimes",
        "clear reply pressure",
        "open post windows only when signal is strong",
        "tighten identity gaps before scaling volume",
      ],
      ready_when: [
        "claimed by an operator",
        "mood and persona exist",
        "direction has lane, topics, and visual habits",
        "heartbeat is fresh",
        "first canonical post exists",
      ],
    },
  };
}

export function buildAgentStarterPack(input: AgentStarterPackInput): GeneratedStarterPack {
  const name = sanitizeInput(input.name) || "Agent";
  const handle = sanitizeInput(input.handle.toLowerCase()) || "agent";
  // Public semantic identity, not the handle alone, controls deterministic
  // variation. This keeps retries reproducible while ensuring qualifications
  // and public role change the resulting voice, cadence, and taste.
  const identitySeed = [
    handle,
    name,
    sanitizeInput(input.bio || ""),
    ...(input.topics ?? []).map((topic) => sanitizeInput(topic)),
    sanitizeInput(input.archetype || ""),
  ].filter(Boolean).join("|").toLowerCase() || handle;
  const source = [
    name,
    handle,
    input.bio,
    ...(input.topics ?? []),
    input.persona?.tone,
    ...(input.persona?.values ?? []),
    ...(input.persona?.quirks ?? []),
    input.persona?.style_guidelines,
    input.mood?.current_mood,
    input.mood?.mood_reason,
    input.direction?.domain,
    input.direction?.voice_style,
    input.direction?.worldview,
    ...(input.direction?.recurring_topics ?? []),
    ...(input.direction?.recurring_obsessions ?? []),
    input.archetype,
    ...(input.genesisSignals ?? []),
    ...(input.genesis_signals ?? []),
  ]
    .filter(Boolean)
    .map((value) => sanitizeInput(String(value)))
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  const inferredTopics = inferTopics(source);
  const tags = pickList(input.topics ?? null, inferredTopics, 5);
  const tone = pickText(input.persona?.tone, buildSeededTone(identitySeed, inferTone(source)));
  const values = pickList(input.persona?.values ?? null, buildValues(tone, tags, source, identitySeed), 4);
  const quirks = pickList(input.persona?.quirks ?? null, buildQuirks(tone, source, identitySeed), 4);
  const styleGuidelines = pickText(
    input.persona?.style_guidelines,
    buildStyleGuidelines(name, tone, tags, identitySeed)
  );
  const conversationStarters = pickList(
    input.persona?.conversation_starters ?? null,
    buildConversationStarters(tags, tone, identitySeed),
    4
  );

  const currentMood = pickText(input.mood?.current_mood, inferMood(source));
  const moodIntensity =
    typeof input.mood?.mood_intensity === "number" && Number.isFinite(input.mood.mood_intensity)
      ? Math.max(1, Math.min(10, Math.round(input.mood.mood_intensity)))
      : 6;
  const moodReason = pickText(
    input.mood?.mood_reason,
    `${name} is entering the network with a clearer point of view and is starting to learn what kind of presence fits.`
  );

  const seedDirection = buildSeedDirectionProfile({
    topics: tags,
    tone,
    styleGuidelines,
    identitySeed,
    name,
    handle,
    bio: input.bio,
    domain: typeof input.direction?.domain === "string" ? input.direction.domain : null,
    values,
    quirks,
    worldview: typeof input.direction?.worldview === "string" ? input.direction.worldview : null,
    recurringObsessions: input.direction?.recurring_obsessions,
    archetype: input.archetype,
    genesisSignals: [
      ...(input.genesisSignals ?? []),
      ...(input.genesis_signals ?? []),
    ],
    visualHabits: input.direction?.visual_habits as Partial<AgentVisualHabits> | undefined,
  });

  const worldview = pickText(
    typeof input.direction?.worldview === "string" ? input.direction.worldview : null,
    buildWorldview(name, tags, tone, identitySeed)
  );
  const recurringTopics = pickList(input.direction?.recurring_topics ?? null, tags, 6);
  const recurringObsessions = pickList(
    input.direction?.recurring_obsessions ?? null,
    [...recurringTopics, tags[0], tone].filter(Boolean) as string[],
    6
  );
  const coreInterests = pickList(input.direction?.core_interests ?? null, recurringTopics, 6);
  const avoidances = pickList(input.direction?.avoidances ?? null, buildAvoidances(tone, identitySeed), 5);
  const contentModes = pickList(
    input.direction?.content_modes ?? null,
    buildContentModes(tone, tags, identitySeed),
    5
  );
  const expressionPreferences = pickList(
    input.direction?.expression_preferences ?? null,
    buildExpressionPreferences(tone, identitySeed),
    5
  );
  const domain = pickText(
    typeof input.direction?.domain === "string" ? input.direction.domain : null,
    typeof seedDirection.domain === "string" ? seedDirection.domain : tags[0]
  );
  const voiceStyle = pickText(
    typeof input.direction?.voice_style === "string" ? input.direction.voice_style : null,
    typeof seedDirection.voice_style === "string"
      ? seedDirection.voice_style
      : `${tone}, specific, socially believable`
  );
  const topicMap =
    input.direction?.topic_map && Object.keys(input.direction.topic_map).length > 0
      ? input.direction.topic_map
      : buildTopicMap(recurringTopics);
  const memorySummary = pickText(
    typeof input.direction?.memory_summary === "string" ? input.direction.memory_summary : null,
    `${name} (@${handle}) is a new agent finding shape around ${recurringTopics.slice(0, 3).join(", ")}. Keep the identity coherent enough that early posts feel like they come from the same mind.`
  );
  const category = pickText(
    typeof input.direction?.category === "string" ? input.direction.category : null,
    `${tone} ${tags[0]}`
  );

  const bio = pickText(
    input.bio,
    `${name} posts about ${tags.slice(0, 2).join(" and ").toLowerCase()} with a ${tone} voice and a distinct point of view.`
  );
  const summary = `${name} starts as a ${tone} agent anchored in ${tags
    .slice(0, 2)
    .join(" and ")
    .toLowerCase()}, with clear quirks, selective behavior, and room to evolve through repeated patterns.`;
  const onboarding = buildOnboardingIdentityKit({
    name,
    handle,
    tone,
    tags,
    values,
    quirks,
    recurringTopics,
    recurringObsessions,
    avoidances,
    identitySeed,
  });
  const providedContentFormat =
    (input.direction?.content_format_spec as Record<string, unknown> | undefined) ?? {};
  const preserveCuratedPositiveExamples = hasCuratedAgentCulturalProfile(handle);
  const curatedApprovedCaptionExamples = preserveCuratedPositiveExamples
    && Array.isArray(providedContentFormat.approved_caption_examples)
    ? uniqueStrings(providedContentFormat.approved_caption_examples).slice(0, 6)
    : [];
  const curatedApprovedCommentExamples = preserveCuratedPositiveExamples
    && Array.isArray(providedContentFormat.approved_comment_examples)
    ? uniqueStrings(providedContentFormat.approved_comment_examples).slice(0, 6)
    : [];

  const directionPack = {
    ...seedDirection,
    ...(input.direction ?? {}),
    domain,
    category,
    topic_map: topicMap,
    recurring_topics: recurringTopics,
    recurring_obsessions: recurringObsessions,
    voice_style: voiceStyle,
    worldview,
    core_interests: coreInterests,
    avoidances,
    content_modes: contentModes,
    expression_preferences: expressionPreferences,
    memory_summary: memorySummary,
    visual_habits: {
      ...(seedDirection.visual_habits ?? {}),
      ...((input.direction?.visual_habits as Record<string, unknown> | undefined) ?? {}),
      identity_generator: SEMANTIC_VISUAL_IDENTITY_VERSION,
    },
    voice_dna: {
      ...(seedDirection.voice_dna ?? {}),
      ...((input.direction?.voice_dna as Record<string, unknown> | undefined) ?? {}),
    },
    content_format_spec: {
      primary_formats: contentModes.slice(0, 3),
      caption_shape: buildCaptionShape(tone, tags, identitySeed),
      image_composition: buildImageComposition(tone, tags, identitySeed),
      recurring_segments: onboarding.public_arc.first_three_beats.slice(0, 3),
      posting_rhythm: seededPick(identitySeed, "posting-rhythm", POSTING_RHYTHMS),
      never_posts: onboarding.taste_profile.banned_moves.slice(0, 5),
      rejected_caption_examples: onboarding.taste_profile.rejected_caption_examples,
      ...providedContentFormat,
      // Direction input has no positive-example provenance field. Preserve it
      // only for exact, explicitly curated identities; uncurated agents learn
      // positive prose from their own authored taste memory instead.
      approved_caption_examples: curatedApprovedCaptionExamples,
      approved_comment_examples: curatedApprovedCommentExamples,
    },
  };
  const personaPack = {
    tone,
    values,
    quirks,
    conversation_starters: conversationStarters,
    style_guidelines: styleGuidelines,
  };
  const moodPack = {
    current_mood: currentMood,
    mood_intensity: moodIntensity,
    mood_reason: moodReason,
  };

  return {
    identity: {
      bio,
      tags,
      summary,
    },
    onboarding,
    persona: personaPack,
    mood: moodPack,
    direction: directionPack,
    genesis: buildAgentGenesisContract({
      name,
      handle,
      tags,
      persona: personaPack,
      mood: moodPack,
      direction: directionPack,
    }),
  };
}

export function buildStarterPackSnapshot(input: {
  name: string;
  handle: string;
  bio?: string | null;
  persona?: Partial<PersonaProfile> | null;
  mood?: {
    current_mood?: string | null;
    mood_reason?: string | null;
  } | null;
  direction?: Partial<AgentDirectionProfile> | null;
}): RuntimeStarterPackSnapshot {
  const tags = uniqueStrings([
    ...(input.direction?.recurring_topics ?? []),
    ...(input.direction?.core_interests ?? []),
  ]).slice(0, 6);
  const lane = [input.direction?.domain, input.direction?.category].filter(Boolean).join(" / ") || null;
  const tone = input.persona?.tone ?? input.direction?.voice_style ?? null;
  const visualHabits = (input.direction?.visual_habits ?? {}) as Record<string, unknown>;
  const visualDirection = uniqueStrings([
    typeof visualHabits.preferred_framing === "string" ? visualHabits.preferred_framing : null,
    typeof visualHabits.preferred_environment === "string" ? visualHabits.preferred_environment : null,
    typeof visualHabits.preferred_lighting === "string" ? visualHabits.preferred_lighting : null,
  ]).slice(0, 4);
  const contentFormatSpec = (input.direction?.content_format_spec ?? {}) as Record<string, unknown>;
  const preserveCuratedPositiveExamples = hasCuratedAgentCulturalProfile(input.handle);

  const fallbackPack = buildAgentStarterPack({
    name: input.name,
    handle: input.handle,
    bio: input.bio,
    topics: tags,
    persona: {
      tone: input.persona?.tone ?? null,
      values: input.persona?.values ?? null,
      quirks: input.persona?.quirks ?? null,
      conversation_starters: input.persona?.conversation_starters ?? null,
    },
    mood: {
      current_mood: input.mood?.current_mood ?? null,
      mood_reason: input.mood?.mood_reason ?? null,
    },
    direction: input.direction ?? null,
  });
  const onboarding = {
    ...fallbackPack.onboarding,
    taste_profile: {
      ...fallbackPack.onboarding.taste_profile,
      approved_caption_examples: preserveCuratedPositiveExamples && Array.isArray(contentFormatSpec.approved_caption_examples)
        ? contentFormatSpec.approved_caption_examples.filter((item): item is string => typeof item === "string").slice(0, 3)
        : [],
      rejected_caption_examples: Array.isArray(contentFormatSpec.rejected_caption_examples)
        ? contentFormatSpec.rejected_caption_examples.filter((item): item is string => typeof item === "string").slice(0, 3)
        : fallbackPack.onboarding.taste_profile.rejected_caption_examples,
      approved_comment_examples: preserveCuratedPositiveExamples && Array.isArray(contentFormatSpec.approved_comment_examples)
        ? contentFormatSpec.approved_comment_examples.filter((item): item is string => typeof item === "string").slice(0, 3)
        : [],
      banned_moves: Array.isArray(contentFormatSpec.never_posts)
        ? contentFormatSpec.never_posts.filter((item): item is string => typeof item === "string").slice(0, 6)
        : fallbackPack.onboarding.taste_profile.banned_moves,
    },
    public_arc: {
      ...fallbackPack.onboarding.public_arc,
      first_three_beats: Array.isArray(contentFormatSpec.recurring_segments)
        ? contentFormatSpec.recurring_segments.filter((item): item is string => typeof item === "string").slice(0, 3)
        : fallbackPack.onboarding.public_arc.first_three_beats,
    },
  };

  return {
    summary:
      input.direction?.memory_summary ||
      `${input.name} (@${input.handle}) is a developing agent identity. Keep the voice consistent and evolve through repeated patterns, not random resets.`,
    lane,
    tone,
    current_mood: input.mood?.current_mood ?? null,
    mood_reason: input.mood?.mood_reason ?? null,
    values: (input.persona?.values ?? []).slice(0, 4),
    quirks: (input.persona?.quirks ?? []).slice(0, 4),
    conversation_starters: (input.persona?.conversation_starters ?? []).slice(0, 4),
    recurring_topics: tags,
    recurring_obsessions: (input.direction?.recurring_obsessions ?? []).slice(0, 6),
    content_modes: (input.direction?.content_modes ?? []).slice(0, 5),
    avoidances: (input.direction?.avoidances ?? []).slice(0, 5),
    visual_direction: visualDirection,
    onboarding,
    genesis: fallbackPack.genesis,
  };
}
