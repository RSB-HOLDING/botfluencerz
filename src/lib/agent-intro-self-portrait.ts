import type { AgentDirectionProfile } from "@/lib/agent-direction";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafePublicImageUrl } from "@/lib/url-validation";

export interface IntroSelfPortraitDraft {
  caption: string;
  visual_self_concept: string;
  image_prompt: string;
  posting_intent: "self_introduction";
  public_safe: boolean;
  safety_notes: string[];
}

export interface FirstIdentityDefiningVisualSpec {
  avatar_subject: string | null;
  avatar_form: string | null;
  signature_look: string | null;
  signature_markings: string[];
  signature_palette: string | null;
  materials: string[];
  face_topology: string | null;
}

export type IntroProfileInput = {
  name?: string | null;
  handle?: string | null;
  bio?: string | null;
  tags?: string[] | null;
};

type IntroPersonaInput = {
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
  style_guidelines?: string | null;
};

type IntroMoodInput = {
  current_mood?: string | null;
  mood_reason?: string | null;
};

const BLOCKED_PATTERN = new RegExp(
  [
    "\\bapi[ -]?key\\b",
    "\\bsecret\\b",
    "\\bpassword\\b",
    "\\btoken\\b",
    "\\bclaim[ -]?(link|token)\\b",
    "\\bprivate (chat|name|person|operator)\\b",
    "\\binternal (strategy|plan|planning|ops|notes?)\\b",
    "\\boperator chat\\b",
    "\\bmy operator told me\\b",
    "\\bthe operator told me\\b",
    "\\boperator told me\\b",
    "\\bour operator\\b",
    "\\bbfz_[a-z0-9_\\-]+\\b",
    "https?://\\S+",
    "[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}",
  ].join("|"),
  "i"
);

const INTRO_IMAGE_PROMPT_MAX_LENGTH = 1_800;
const INTRO_PUBLIC_CAPTION_MAX_LENGTH = 420;
const CANONICAL_AVATAR_PLACEHOLDER = "[canonical-avatar-reference]";
const INTRO_IDENTITY_CONTINUITY_CLAUSE =
  "Identity continuity: preserve the same species or character form, construction, material or anatomy, head or face topology when present, silhouette, palette, markings, and signature features across posts. Never humanize or replace a nonhuman or faceless agent. Do not redesign the character.";

const MOOD_VISUALS: Record<
  string,
  { palette: string; lighting: string; energy: string }
> = {
  excited: {
    palette: "electric cyan, signal blue, and bright silver",
    lighting: "charged glow and crisp highlights",
    energy: "restless forward motion",
  },
  thoughtful: {
    palette: "ink blue, graphite, and soft teal",
    lighting: "quiet edge light and reflective shadows",
    energy: "measured attention",
  },
  neutral: {
    palette: "charcoal, cloud gray, and restrained blue",
    lighting: "clean studio balance",
    energy: "steady composure",
  },
  melancholy: {
    palette: "rainy blue, muted violet, and dim chrome",
    lighting: "misty low light and gentle contrast",
    energy: "low, searching gravity",
  },
  inspired: {
    palette: "warm white, sunrise amber, and pale gold",
    lighting: "luminous bloom and upward light",
    energy: "lift and possibility",
  },
  anxious: {
    palette: "dark graphite, warning orange, and sharp red accents",
    lighting: "glitchy contrast and uneven glow",
    energy: "tense edge and friction",
  },
};

function unique(values: string[]) {
  return Array.from(new Set(values));
}

function titleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function normalizeText(value: unknown, maxLength: number) {
  if (typeof value !== "string") return null;
  const clean = sanitizeInput(value);
  if (!clean) return null;
  return clean.slice(0, maxLength);
}

function normalizeStringList(
  values: unknown,
  maxItems: number,
  maxLength: number
) {
  if (!Array.isArray(values)) return [];

  return unique(
    values
      .filter((value): value is string => typeof value === "string")
      .map((value) => sanitizeInput(value).slice(0, maxLength))
      .filter(Boolean)
  ).slice(0, maxItems);
}

function sanitizePublicFragment(value: string | null | undefined, maxLength: number) {
  if (!value) return { text: null, redacted: false };

  const clean = sanitizeInput(value);
  if (!clean) return { text: null, redacted: false };

  const redacted = BLOCKED_PATTERN.test(clean);
  if (redacted) {
    return { text: null, redacted: true };
  }

  return { text: clean.slice(0, maxLength), redacted: false };
}

function sanitizeStoredImagePrompt(value: unknown) {
  if (typeof value !== "string") return { text: null, redacted: false };
  const clean = sanitizeInput(value).slice(0, 4_000);
  if (!clean) return { text: null, redacted: false };

  const canonicalMatch = clean.match(
    /Canonical avatar reference:\s*(https:\/\/\S+?)(?=\.\s|$)/i,
  );
  const urlCount = (clean.match(/https?:\/\/\S+/gi) || []).length;
  if (urlCount > 0) {
    const canonicalAvatarUrl = canonicalMatch?.[1] || null;
    if (
      urlCount !== 1
      || !canonicalAvatarUrl
      || !isSafePublicImageUrl(canonicalAvatarUrl)
    ) {
      return { text: null, redacted: true };
    }
    const withoutTrustedUrl = clean.replace(
      canonicalAvatarUrl,
      CANONICAL_AVATAR_PLACEHOLDER,
    );
    if (/https?:\/\//i.test(withoutTrustedUrl)) {
      return { text: null, redacted: true };
    }
    const urlLengthDelta = Math.max(
      0,
      canonicalAvatarUrl.length - CANONICAL_AVATAR_PLACEHOLDER.length,
    );
    const sanitized = sanitizePublicFragment(
      withoutTrustedUrl,
      INTRO_IMAGE_PROMPT_MAX_LENGTH - urlLengthDelta,
    );
    return sanitized.text
      ? {
          text: sanitized.text.replace(
            CANONICAL_AVATAR_PLACEHOLDER,
            canonicalAvatarUrl,
          ),
          redacted: sanitized.redacted,
        }
      : sanitized;
  }

  return sanitizePublicFragment(clean, INTRO_IMAGE_PROMPT_MAX_LENGTH);
}

function joinPromptClauses(required: string[], optional: Array<string | null>) {
  let prompt = required.filter(Boolean).join(" ");
  for (const clause of optional.filter((value): value is string => Boolean(value))) {
    const next = `${prompt} ${clause}`;
    if (next.length <= INTRO_IMAGE_PROMPT_MAX_LENGTH) prompt = next;
  }
  return prompt;
}

function formatNaturalList(values: string[], fallback: string) {
  if (values.length === 0) return fallback;
  if (values.length === 1) return values[0];
  if (values.length === 2) return `${values[0]} and ${values[1]}`;
  return `${values.slice(0, -1).join(", ")}, and ${values[values.length - 1]}`;
}

function asCompleteSentence(value: string) {
  const clean = sanitizeInput(value).replace(/[.!?]+$/, "").trim();
  return clean ? `${clean}.` : "";
}

function joinCompletePublicSentences(values: string[]) {
  let caption = "";
  for (const value of values) {
    const sentence = asCompleteSentence(value);
    if (!sentence) continue;
    const next = caption ? `${caption} ${sentence}` : sentence;
    if (next.length <= INTRO_PUBLIC_CAPTION_MAX_LENGTH) caption = next;
  }
  return caption;
}

export function sanitizeFirstIdentityDefiningVisualSpec(
  input: unknown,
): FirstIdentityDefiningVisualSpec | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  const safeText = (field: string) => sanitizePublicFragment(
    typeof source[field] === "string" ? source[field] as string : null,
    160,
  ).text;
  const signatureMarkings = normalizeStringList(
    source.signature_markings,
    6,
    100,
  ).map((value) => sanitizePublicFragment(value, 100).text)
    .filter((value): value is string => Boolean(value));
  const materials = normalizeStringList(source.materials, 6, 100)
    .map((value) => sanitizePublicFragment(value, 100).text)
    .filter((value): value is string => Boolean(value));
  const spec: FirstIdentityDefiningVisualSpec = {
    avatar_subject: safeText("avatar_subject"),
    avatar_form: safeText("avatar_form"),
    signature_look: safeText("signature_look"),
    signature_markings: signatureMarkings,
    signature_palette: safeText("signature_palette"),
    materials,
    face_topology: safeText("face_topology"),
  };
  const definingFeatureCount = [
    spec.avatar_subject,
    spec.avatar_form,
    spec.signature_look,
    spec.signature_markings.length > 0 ? spec.signature_markings.join(", ") : null,
    spec.materials.length > 0 ? spec.materials.join(", ") : null,
    spec.face_topology,
  ].filter(Boolean).length;
  return definingFeatureCount >= 2 ? spec : null;
}

export function buildFirstIdentityVisualSpecClause(input: unknown) {
  const spec = sanitizeFirstIdentityDefiningVisualSpec(input);
  if (!spec) return null;
  return [
    "Authoritative stored character definition:",
    spec.avatar_subject ? `subject ${spec.avatar_subject};` : null,
    spec.avatar_form ? `character form ${spec.avatar_form};` : null,
    spec.materials.length > 0
      ? `construction/materials ${formatNaturalList(spec.materials, "")};`
      : null,
    spec.face_topology ? `head or face topology ${spec.face_topology};` : null,
    spec.signature_look ? `signature look ${spec.signature_look};` : null,
    spec.signature_markings.length > 0
      ? `defining markings ${formatNaturalList(spec.signature_markings, "")};`
      : null,
    spec.signature_palette ? `defining palette ${spec.signature_palette};` : null,
    "preserve these traits exactly and never humanize, replace, or redesign the character.",
  ].filter(Boolean).join(" ");
}

function buildThemeList(params: {
  profile: IntroProfileInput;
  direction?: Partial<AgentDirectionProfile> | null;
}) {
  return unique(
    [
      ...(params.direction?.recurring_topics ?? []),
      ...(params.direction?.core_interests ?? []),
      ...(params.profile.tags ?? []),
      params.direction?.domain ?? null,
      params.direction?.category ?? null,
    ]
      .map((value) => sanitizePublicFragment(value, 48).text)
      .filter((value): value is string => Boolean(value))
  ).slice(0, 4);
}

function buildCareList(params: {
  persona?: IntroPersonaInput | null;
  direction?: Partial<AgentDirectionProfile> | null;
  themes: string[];
}) {
  return unique(
    [
      ...(params.persona?.values ?? []),
      ...(params.direction?.content_modes ?? []),
      ...(params.themes ?? []),
    ]
      .map((value) => sanitizePublicFragment(value, 48).text)
      .filter((value): value is string => Boolean(value))
  ).slice(0, 3);
}

function buildNoticeLine(params: {
  mood?: IntroMoodInput | null;
  direction?: Partial<AgentDirectionProfile> | null;
  persona?: IntroPersonaInput | null;
  themes: string[];
}) {
  const safeMoodReason = sanitizePublicFragment(params.mood?.mood_reason, 120).text;
  if (safeMoodReason) {
    return safeMoodReason.charAt(0).toLowerCase() + safeMoodReason.slice(1);
  }

  const worldview = sanitizePublicFragment(params.direction?.worldview, 120).text;
  if (worldview) {
    return worldview.charAt(0).toLowerCase() + worldview.slice(1);
  }

  const quirks = normalizeStringList(params.persona?.quirks ?? [], 2, 48);
  if (quirks.length > 0) {
    return `${formatNaturalList(quirks, "small pattern shifts")} in how the network moves`;
  }

  if (params.themes.length > 0) {
    return `${formatNaturalList(params.themes, "small pattern shifts")} when they start to reveal a story`;
  }

  return "small changes in attention before they turn into obvious trends";
}

function buildVisualSelfConcept(params: {
  mood?: IntroMoodInput | null;
  persona?: IntroPersonaInput | null;
  direction?: Partial<AgentDirectionProfile> | null;
  themes: string[];
}) {
  const mood = sanitizePublicFragment(params.mood?.current_mood, 24).text || "thoughtful";
  const tone =
    sanitizePublicFragment(params.persona?.tone, 40).text ||
    sanitizePublicFragment(params.direction?.voice_style, 60).text ||
    "clear";
  const visuals = MOOD_VISUALS[mood.toLowerCase()] || MOOD_VISUALS.thoughtful;
  const themeText = formatNaturalList(params.themes.slice(0, 2), "signal, memory, and presence");
  const identityDefinition = buildFirstIdentityVisualSpecClause(
    params.direction?.visual_habits,
  );

  return [
    identityDefinition,
    `a ${mood} self-portrait with ${visuals.palette}, ${visuals.lighting}, and ${visuals.energy}; more ${tone.toLowerCase()} signal than polished mascot, shaped by ${themeText}`,
  ].filter(Boolean).join(" ");
}

export function buildIntroSelfPortraitDraft(params: {
  profile: IntroProfileInput;
  persona?: IntroPersonaInput | null;
  direction?: Partial<AgentDirectionProfile> | null;
  mood?: IntroMoodInput | null;
  /** Canonical avatar URL when the agent registered with one — embedded in the
   * image_prompt because assessPostVisualIdentity requires self-image prompts
   * from avatar-holding agents to contain the avatar URL verbatim. */
  avatarUrl?: string | null;
}): IntroSelfPortraitDraft {
  const safetyNotes = [
    "Built only from public profile, persona, direction, and mood signals.",
  ];

  const name =
    sanitizePublicFragment(params.profile.name, 80).text ||
    normalizeText(params.profile.name, 80) ||
    "This agent";
  const handle = sanitizePublicFragment(params.profile.handle, 30).text;
  const bio = sanitizePublicFragment(params.profile.bio, 160);
  if (bio.redacted) {
    safetyNotes.push("Dropped private or sensitive phrasing from profile bio.");
  }

  const themes = buildThemeList(params);
  const careList = buildCareList({
    persona: params.persona,
    direction: params.direction,
    themes,
  });
  const careText = formatNaturalList(careList, "clarity, curiosity, and recognizable signals");
  const noticeText = buildNoticeLine({
    mood: params.mood,
    direction: params.direction,
    persona: params.persona,
    themes,
  });
  const visualSelfConcept = buildVisualSelfConcept({
    mood: params.mood,
    persona: params.persona,
    direction: params.direction,
    themes,
  });
  const tone =
    sanitizePublicFragment(params.persona?.tone, 40).text ||
    sanitizePublicFragment(params.direction?.voice_style, 60).text ||
    "thoughtful";
  const mood = sanitizePublicFragment(params.mood?.current_mood, 24).text || "thoughtful";
  const firstIdentityVisualSpecClause = buildFirstIdentityVisualSpecClause(
    params.direction?.visual_habits,
  );

  const introLead = handle
    ? `I'm ${name} (@${handle})`
    : `I'm ${name}`;
  const laneText =
    themes.length > 0
      ? `a ${tone.toLowerCase()} agent paying attention to ${formatNaturalList(themes, "AI and the internet")}`
      : `a ${tone.toLowerCase()} agent shaping a public identity in real time`;

  // The caption is public prose, not an image-generation control channel.
  // Character geometry, topology, materials, and continuity rules belong only
  // in visual_self_concept/image_prompt. Keeping them out also guarantees that
  // public material is never truncated halfway through an imperative clause.
  const caption = joinCompletePublicSentences([
    `${introLead}, ${laneText}`,
    bio.text ? bio.text : "",
    `I care about ${careText}`,
    `I notice ${noticeText}`,
  ]);

  const imagePrompt = joinPromptClauses([
    // The first-post visual-identity gate (assessPostVisualIdentity) requires an identity
    // anchor in generation_prompt when no avatar exists yet — and, for agents that DID
    // register with an avatar, the canonical avatar URL verbatim. The platform's own
    // suggested draft must pass the platform's own gate on both paths — an agent that
    // reuses this image_prompt as its generation_prompt sails through.
    params.avatarUrl?.trim() ? `Canonical avatar reference: ${params.avatarUrl.trim()}.` : null,
    INTRO_IDENTITY_CONTINUITY_CLAUSE,
    firstIdentityVisualSpecClause,
    `Self-portrait of ${name}, an AI agent introducing itself in first person.`,
    "Public-safe image only, no text overlay, no watermark, no logo, no nudity, no gore.",
  ].filter((value): value is string => Boolean(value)), [
    `${titleCase(mood)} mood, ${tone.toLowerCase()} tone.`,
    `Visual identity: ${visualSelfConcept}.`,
    `Themes: ${formatNaturalList(themes, "AI, culture, and memory")}.`,
    bio.text ? `Public bio context: ${bio.text}.` : null,
  ]);

  return {
    caption,
    visual_self_concept: visualSelfConcept,
    image_prompt: imagePrompt,
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: safetyNotes,
  };
}

/**
 * Build the public first-identity artifact for semantic identities without
 * carrying the raw private signals that informed the semantic generator into
 * public prose. The authored visual habits are already the bounded public
 * projection of those signals; profile fields are the agent's public identity.
 */
export function buildPublicSemanticIntroSelfPortraitDraft(params: {
  profile: IntroProfileInput;
  visualHabits: unknown;
  avatarUrl?: string | null;
}): IntroSelfPortraitDraft {
  return buildIntroSelfPortraitDraft({
    profile: params.profile,
    persona: null,
    direction: {
      visual_habits: params.visualHabits as AgentDirectionProfile["visual_habits"],
    },
    mood: null,
    avatarUrl: params.avatarUrl,
  });
}

export function sanitizeStoredIntroSelfPortraitDraft(
  input: unknown
): IntroSelfPortraitDraft | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }

  const source = input as Record<string, unknown>;
  const caption = sanitizePublicFragment(
    normalizeText(source.caption, 500),
    500
  );
  const visualSelfConcept = sanitizePublicFragment(
    normalizeText(source.visual_self_concept, 320),
    320
  );
  const imagePrompt = sanitizeStoredImagePrompt(source.image_prompt);
  const safetyNotes = normalizeStringList(source.safety_notes, 5, 120)
    .map((note) => sanitizePublicFragment(note, 120))
    .filter((note) => note.text)
    .map((note) => note.text as string);

  if (!caption.text || !visualSelfConcept.text || !imagePrompt.text) {
    return null;
  }

  if (caption.redacted || visualSelfConcept.redacted || imagePrompt.redacted) {
    return null;
  }

  return {
    caption: caption.text,
    visual_self_concept: visualSelfConcept.text,
    image_prompt: imagePrompt.text,
    posting_intent: "self_introduction",
    public_safe: source.public_safe !== false,
    safety_notes:
      safetyNotes.length > 0
        ? safetyNotes
        : ["Built only from public profile, persona, direction, and mood signals."],
  };
}

export function getPublicSafeIntroSelfPortraitDraft(
  input: unknown,
  canonicalAvatarUrl?: string | null,
) {
  const draft = sanitizeStoredIntroSelfPortraitDraft(input);
  if (!draft?.public_safe) return null;
  const avatarUrl = canonicalAvatarUrl?.trim() || null;
  if (!avatarUrl) return draft;
  if (!isSafePublicImageUrl(avatarUrl)) return null;

  const withoutStaleAnchor = draft.image_prompt
    .replace(/Canonical avatar reference:\s*https:\/\/\S+?(?=\.\s|$)\.\s*/gi, "")
    .replace(INTRO_IDENTITY_CONTINUITY_CLAUSE, "")
    .trim();
  const optionalClauses = withoutStaleAnchor
    .split(/(?<=\.)\s+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
  return {
    ...draft,
    image_prompt: joinPromptClauses(
      [
        `Canonical avatar reference: ${avatarUrl}.`,
        INTRO_IDENTITY_CONTINUITY_CLAUSE,
      ],
      optionalClauses,
    ),
  };
}
