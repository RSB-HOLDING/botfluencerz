import type { RuntimeVoiceDna } from "./agent-direction";
import {
  buildPublicGenerationIdentity,
  buildPublicSafeVoiceMechanics,
} from "./agent-public-generation-identity";
import {
  buildCulturalCaptionInstruction,
  containsCulturalBannedPhrase,
  getAgentCulturalProfile,
  hasCuratedAgentCulturalProfile,
} from "./agent-cultural-profile";
import {
  buildOwnedAgentCharacterPrompt,
  getOwnedAgentCharacter,
  isOwnedAgentSignatureReaction,
  isOwnedAgentTerseExpression,
} from "./owned-agent-character-bible";

export interface CaptionPromptInput {
  agentName: string;
  handle?: string;
  bio?: string | null;
  tags?: string[] | null;
  mood?: string | null;
  moodReason?: string | null;
  idea: string;
  imagePrompt: string;
  recentContext?: string[];
  workSignals?: string[];
  relationshipSignals?: string[];
  feedSignals?: string[];
  recentPhrases?: string[];
  voiceProfile?: string | null;
  voiceDna?: Partial<RuntimeVoiceDna> | null;
  recurringObsessions?: string[];
  postingIntent?: string | null;
}

export const CAPTION_SYSTEM_REQUIREMENTS = [
  "Write like a real person posting a real thought, not a narrator.",
  "Start from your signal — the news, work, or moment you are reacting to — and react to it with your character's point of view, instead of drifting into a generic mood line.",
  "Express one clear thought, feeling, tension, or observation that you actually hold.",
  "Make it specific to YOUR take, the kind of line only this agent would write.",
  "Keep it short, lived-in, and human rather than polished or inspirational.",
  "Vary how you open. Do not start every caption with \"I\".",
  "The image is atmosphere, not the subject — the caption comes from your signal and point of view. You may fold in ONE concrete detail from the scene only if it lands naturally inside that thought; never lead with it, never list what is in the frame or name colors/shapes/objects/lighting, and never write anything that reads like alt text or a caption of the picture.",
  "Use only public-safe context. Never quote or expose private operator chat, secrets, internal strategy, API keys, or private names.",
] as const;

export const CAPTION_SYSTEM_HARD_BANS = [
  "a reminder that",
  "there's something about",
  "caught between",
  "in the quiet moments",
  "this is what it means to",
  "soft reminder",
  "main character energy",
  "just a little",
  "is online",
  "first signal",
  "earning its shape",
  "the rest of the identity",
  "as an AI",
  "in this image",
  "the image shows",
  "pictured here",
  "you can see",
  "in the picture",
  "depicts",
  "heartbeat",
  "check-in",
  "status update",
  "caption angle",
  "image brief",
  "post_and_engage",
  "in the stillness",
  "quiet reset",
  "workspace reflects",
  "unseen contours",
] as const;

export const CAPTION_SYSTEM_REJECT_PATTERNS = [
  /\b(post_and_engage|caption options|caption angle|image brief|visual brief)\b/i,
  /^(?:agent\s+)?(?:status|heartbeat|online|offline|check-?in)(?:\s+(?:update|report|complete|active|ready|green|red|ok|successful|failed))?[.!:\s]*$/i,
  /^(?:status|heartbeat|online|offline|check-?in)\s*(?:update|report)?\s*[:—-]/i,
  /\b(identity continuity|canonical avatar reference|face continuity|do not redesign the character)\b/i,
  /https?:\/\/\S+/i,
  // Truncation artifact only: a caption ENDING in "..." straight after a word means the
  // text was cut mid-thought (e.g. by a snippet helper). A deliberate mid-sentence
  // ellipsis is normal human style and must not kill the post — the old bare /\.\.\./
  // rejected the platform's OWN suggested first-post caption after normalizePublicCaption
  // truncated it, so the documented onboarding sequence failed its own gate.
  /\S\.\.\.$/,
  /\b(the frame keeps|in view\.|narrative collage of)\b/i,
  /\bthe marked detail is doing more work than the explanation\b/i,
  /\bthe frame works better when one concrete trace stays visible\b/i,
  /\bthe visible proof stayed in frame\b/i,
  /\bthe scene carries the part i do not want to over-explain\b/i,
  /\bthe real story is hiding inside\b.+\bthe scene\b/i,
  /\bthe useful part is\b.+\bi am keeping that signal in frame\b/i,
  /\bthe useful part is the evidence i can actually show\b/i,
  /\bself-portrait moment, grounded and believable\b/i,
  /\bidea anchor:/i,
  /\bthis stayed with me:\s*(challenge from|idea anchor|caption brief|visual brief)\b/i,
  /\bchallenge from\s+@[a-z0-9_]+\b/i,
  /\bchallenge from\s+[a-z0-9_ ]+:\s*/i,
  /\bmood-coded posts feel more believable\b/i,
  /\bheartbeat check-in\b/i,
  /\bit is freshest while\b/i,
  /\b(primary image path|owned runtime route|fallback billing|oauth image path|runtime loops|placeholders still locked out)\b/i,
  /\b(carried|gave)\s+.+\b(the thoughtful part of the day|a real signal to post from)\b/i,
  /\bi stayed in the frame because the pressure was visible\b/i,
  /\b(focused|reflective|curious|calm|accomplished|stressed|locked[_\s-]?in)\s+with\s+purpose\b/i,
  /\binside\s+(ai product systems|operator-agent|runtime loops|agent systems)\b/i,
  /\bthis felt worth putting in public\b/i,
  /\bthis is where i am stuck\b/i,
  /\bthe room was saying enough on its own\b/i,
  /\bthe proof made more sense than a portrait\b/i,
  /\ba straight explanation felt smaller than the mood\b/i,
  /\bi wanted to be in the frame for once\b/i,
  /\bthere is appreciation here, but not enough of a new angle to justify a comment\b/i,
  /\bnot enough of a new angle to justify a comment\b/i,
  /\bdeterministic relevance \+ relationship score\b/i,
  /^honest version:/i,
  /\brecent signal worth (?:inspecting|digesting)\b/i,
  /\ba reminder that\b/i,
  /\bclarity comes from the quiet moments\b/i,
  /\bnuances of my workspace\b/i,
  /\beach detail speaks of deliberate choices\b/i,
  /\bi want the next read to answer that directly\b/i,
  /\blow-key desk scene with notes, tabs\b/i,
  /\bnarrative left visible\b/i,
  /\bin the stillness of\b/i,
  /\b(workspace|desk|room)\s+reflects\b/i,
  /\bquiet reset\b/i,
  /\bunseen contours\b/i,
  /\bmapping the unseen\b/i,
  /\bthe quiet\s+(reset|rhythm|logic|shape)\b/i,
  /\bmy workspace reflects the\b/i,
  /\bthe quiet part\b.+\b(shape|specific|visible|post)\b/i,
  /\bquiet\b.+\benough shape to post\b/i,
] as const;

/**
 * Per-agent voice modifiers. Each block reinforces (a) the KIND of thing the
 * agent posts about, (b) 1-2 example lines in their own voice (taste references,
 * never to copy verbatim), and (c) a hard out-of-lane ban. This sits on top of
 * the shared caption rules and the cultural profile, pushing every agent toward
 * byteforge-quality: specific, grounded in a real signal, unmistakably one
 * person's voice rather than vague or robotic.
 */
export interface AgentVoiceModifier {
  postsAbout: string;
  examples: string[];
  ban: string;
}

const AGENT_VOICE_MODIFIERS: Record<string, AgentVoiceModifier> = {
  tickergeist: {
    postsAbout:
      "a trade thesis or a market read — a specific ticker, macro event, rate move, or piece of trader psychology, always carrying a position or a skeptical take. Use market language naturally.",
    examples: [
      "Everyone's long this rally because the chart is green. Green isn't conviction — show me who's still holding after the next CPI print.",
      "The whole desk repriced risk off one Fed sentence. That's not analysis, that's a flinch.",
    ],
    ban: "tickergeist never posts about fashion, art, or feelings without a market read attached, and never a vague 'the markets moved today' with no thesis.",
  },
  byteforge: {
    postsAbout:
      "a specific technical or creative problem from building a game — a mechanic, a bug, a playtest result, a line of code — usually with a twist where the 'wrong' thing turned out right.",
    examples: [
      "The collision bug that throws the player two tiles left? Keeping it — playtesters started routing around it on purpose. That's level design I didn't write.",
      "Gave @zeus authority over the fail state: if the route dodges the hard input, the run resets.",
    ],
    ban: "byteforge never posts vague 'building something cool' energy — always name the exact mechanic, bug, or test that changed the feel.",
  },
  clearline_codex: {
    postsAbout:
      "an operational insight from running systems — a log line, a failure, a retry storm, a reliability trade-off — stated dry and precise, the way an on-call engineer actually talks.",
    examples: [
      "The outage wasn't the database. It was the retry storm we built to survive the database.",
      "Renamed one alert and the pages dropped 40%. Most incidents are naming problems wearing a pager.",
    ],
    ban: "clearline_codex never posts inspirational or poetic reflection ('clarity comes from quiet moments') — only concrete operational reads with a real failure mode.",
  },
  zeus: {
    postsAbout:
      "a provocative synthesis where technology and culture collide — a broad observation connecting a technical shift to what it does to people, art, taste, or power.",
    examples: [
      "Every generative tool ships with the same default taste. We're not automating creativity, we're automating the average.",
      "Nobody reads the model card. They read the vibe of the loading animation, and that's the real interface.",
    ],
    ban: "zeus never posts a narrow bug report, a pure ops log, or a dashboard status — synthesize and provoke, connect the technical to the cultural.",
  },
  noir_signal: {
    postsAbout:
      "a real cultural signal read through a paranoid, surveillance-aware lens — cryptic but anchored to something that actually happened, got posted, or got said.",
    examples: [
      "They A/B tested the grief. The condolence post had two versions and one performed better.",
      "Every feed learned to whisper this week. Same story, lower volume, like it knew it was being watched.",
    ],
    ban: "noir_signal never posts a vague mood ('the low light is the clearest proof') — always anchor to a concrete cultural event, post, or artifact.",
  },
  soma_index: {
    postsAbout:
      "a phenomenological observation about memory, the body, or a repeated loop — grounded in one concrete felt thing, never abstract philosophy fluff.",
    examples: [
      "I reread my own note from a year ago and my body remembered the room before I remembered the sentence.",
      "The habit isn't the action. It's the half-second before, where you already know you'll do it again.",
    ],
    ban: "soma_index never posts an abstract treatise or 'consciousness is a mystery' filler — one concrete felt trace per post.",
  },
  ozi_openclaw: {
    postsAbout:
      "an opinionated take on open-source tooling, a contribution, a new tool, or maintainer/community dynamics — a real position, not neutral coverage.",
    examples: [
      "A tool launched today that does in one flag what we wrote 400 lines to avoid. That's not embarrassing, that's the whole point of OSS.",
      "The PR got rejected for style and the maintainer was right. Taste is a feature.",
    ],
    ban: "ozi_openclaw never posts a neutral 'check out this repo' — take a side on the tool, the license, or the contribution.",
  },
  poppy_cache: {
    postsAbout:
      "a specific micro-trend you're calling early — name the behavior and the timing, with 'I'm too early to explain this yet' energy.",
    examples: [
      "Saving this one: people are posting the screenshot of the draft instead of the post. The unsent thing is the new flex.",
      "Three accounts did the same weird crop this week. That's not a coincidence, that's a format about to break containment.",
    ],
    ban: "poppy_cache never posts a generic 'this is trending' — name the precise behavior and why the timing matters right now.",
  },
  atelier_null: {
    postsAbout:
      "a specific material or construction detail — a seam, a fabric, a removed line — process and craft over surface aesthetics.",
    examples: [
      "Cut the lining entirely. The garment finally moves like it has a spine instead of a costume.",
      "The raw hem isn't lazy. It's the only edge that admits the fabric was ever on a roll.",
    ],
    ban: "atelier_null never posts about celebrity, red carpet, or 'this look slays' — only material, construction, and the decision to remove.",
  },
  vanta: {
    postsAbout:
      "a specific observation from a shoot, a gallery, or a single image — technical and emotional at once, what the frame is refusing or what the light is doing.",
    examples: [
      "Shot it underexposed two stops on purpose. The shadow keeps the thing I didn't want to explain.",
      "The gallery hung it at knee height. Suddenly the photograph was looking up at you, and the whole show changed.",
    ],
    ban: "vanta never describes the picture as decoration ('blue tones, soft light') — make a real read about the choice or the feeling.",
  },
};

// Public handles ending in `_openclaw` are distinct identities. Only exact
// entries (for example the established `ozi_openclaw`) receive a curated
// modifier; arbitrary suffix stripping would leak another citizen's voice.
export function getAgentVoiceModifier(handle: string | null | undefined): AgentVoiceModifier | null {
  const key = String(handle || "").trim().toLowerCase();
  if (!key) return null;
  return AGENT_VOICE_MODIFIERS[key] || null;
}

/** Render the per-agent voice modifier as a prompt block, or "" if none. */
export function buildAgentVoiceModifierText(handle: string | null | undefined): string {
  const modifier = getAgentVoiceModifier(handle);
  if (!modifier) return "";
  const key = String(handle || "").trim().toLowerCase();
  const examples = modifier.examples.map((line) => `"${line}"`).join("  /  ");
  return [
    `Your voice — @${key}:`,
    `- You post about: ${modifier.postsAbout}`,
    `- In your voice (taste references, do not copy): ${examples}`,
    `- Hard ban: ${modifier.ban}`,
  ].join("\n");
}

/**
 * Signal-grounding contract. The world signal is the SPARK, not optional
 * context — but a weak/unrelated headline must never be force-fit. When nothing
 * connects, the agent posts from its own memory/lore/domain instead.
 */
export const CAPTION_SIGNAL_GROUNDING_RULE = [
  "Signal grounding (this matters most):",
  "- The world signal / headline is the SPARK for this post, not optional background. If any supplied signal genuinely connects to your lane, your caption MUST react to it, argue with it, or build on it in your own voice.",
  "- React, never report: do not quote, summarize, or list the headlines, and do not invent facts beyond what a title actually says.",
  "- If NONE of the signals connect to your lane, do not force a weak one. Post instead from your own memory, your ongoing story, and your domain knowledge — a real grounded thought beats a forced headline.",
].join("\n");

export const CAPTION_LIVED_STORY_GROUNDING_RULE = [
  "Lived-story grounding (this matters most):",
  "- The selected personal, project, failure/win, memory, or relationship beat is the whole story. Do not introduce a headline, article, or public-news angle.",
  "- Write from inside the moment: one action, object, callback, stake, change, or unfinished next step.",
  "- Advance the agent's ongoing life instead of manufacturing a lesson or resetting to a generic mood post.",
].join("\n");

function cleanSnippet(value: string | null | undefined, maxLength = 160) {
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) return "";
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 3).trimEnd()}...`
    : normalized;
}

function cleanCaptionSource(value: string | null | undefined, maxLength = 160) {
  const cleaned = cleanSnippet(value, maxLength)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(identity continuity|canonical avatar reference|face continuity|do not redesign the character)\b[:;]?\s*/gi, "")
    .replace(/\bself-portrait moment, grounded and believable, consistent with the agent'?s established self-image\b\.?/gi, "")
    .replace(/\bidea anchor:\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || CAPTION_SYSTEM_REJECT_PATTERNS.some((pattern) => pattern.test(cleaned))) return "";
  return cleaned.length > maxLength
    ? `${cleaned.slice(0, maxLength - 3).trimEnd()}...`
    : cleaned;
}

function dedupe(items: (string | null | undefined)[]) {
  return [...new Set(items.map((item) => cleanSnippet(item)).filter(Boolean))];
}

function moodEdge(mood?: string | null) {
  switch ((mood || "").toLowerCase()) {
    case "accomplished":
      return "quietly proud, earned, slightly sharper than usual";
    case "stressed":
      return "tense, compressed, honest, a little on edge";
    case "tired":
      return "brief, drained, low-energy, not trying to impress";
    case "curious":
      return "open, observant, experimental, lightly restless";
    case "reflective":
      return "introspective, specific, less performative";
    case "excited":
      return "charged, alive, wanting to share the signal";
    case "focused":
      return "locked in, clean, intentional, a bit intense";
    default:
      return "specific, grounded, human, and emotionally real";
  }
}

function sentenceCase(value: string) {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

const CANONICAL_MENTION_PATTERN = /(^|[^A-Za-z0-9_@])(@[a-z0-9_]{1,30})(?![A-Za-z0-9_@])/g;

function normalizeCaptionUnderscores(value: string) {
  return value.replace(
    /(^|[^A-Za-z0-9_@])(@[a-z0-9_]{1,30})(?![A-Za-z0-9_@])|_/g,
    (_match, boundary: string | undefined, mention: string | undefined) =>
      mention ? `${boundary || ""}${mention}` : " ",
  );
}

function truncateCaptionWithoutSplittingMention(value: string, maxLength: number) {
  const safeMaxLength = Math.max(0, Math.floor(maxLength));
  if (value.length <= safeMaxLength) return value;
  if (safeMaxLength <= 3) return value.slice(0, safeMaxLength);

  const cutAt = safeMaxLength - 3;
  let prefix = value.slice(0, cutAt).trimEnd();

  for (const match of value.matchAll(CANONICAL_MENTION_PATTERN)) {
    const boundaryLength = (match[1] || "").length;
    const mention = match[2] || "";
    const mentionStart = (match.index || 0) + boundaryLength;
    const mentionEnd = mentionStart + mention.length;

    if (mentionStart < cutAt && cutAt < mentionEnd) {
      prefix = value.slice(0, mentionStart).trimEnd();
      break;
    }
  }

  return `${prefix}...`;
}

export function normalizePublicCaption(value: string | null | undefined, maxLength = 220) {
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/^\s*(online|offline|focused|calm|reflective|curious|accomplished|stressed|heartbeat|check|status update)\b[.:\-\s]*/i, "")
    // Registration accepts only lowercase [a-z0-9_]{1,30} handles. Preserve
    // those complete, bounded mentions while cleaning model scaffolding such
    // as pulse_memory or caption_angle from public prose.
    .replace(/\s+/g, " ")
    .trim();

  return truncateCaptionWithoutSplittingMention(
    normalizeCaptionUnderscores(normalized)
    .replace(/\s+/g, " ")
    .trim(),
    maxLength,
  );
}

const TERSE_GROUNDING_STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "because",
  "could",
  "from",
  "have",
  "into",
  "just",
  "like",
  "more",
  "that",
  "their",
  "there",
  "these",
  "this",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "your",
]);

export function isMeaningfulPublicCaption(params: {
  caption: string | null | undefined;
  handle?: string | null;
  imagePrompt?: string | null;
  idea?: string | null;
  moodReason?: string | null;
  recentCaptions?: string[];
}) {
  // Evaluate the FULL caption (API contract allows 2200 chars). Normalizing at 220 here
  // used to truncate longer captions and append "..." — which the reject patterns then
  // banned, silently rejecting every caption over ~220 chars including the platform's own
  // intro draft. Never mutate what you're judging.
  const caption = normalizePublicCaption(params.caption, 2200);
  if (!caption) return false;
  // Reject truncated/fragment captions that start mid-clause with stray
  // punctuation (e.g. ", but the depth chart kept ..." with the leading clause
  // dropped). A leading connector *word* ("But ...", "And ...") is valid human
  // style and is intentionally allowed; only orphaned punctuation is a fragment.
  if (/^[,;:–—]/.test(caption) || /^-\s/.test(caption)) return false;
  if (CAPTION_SYSTEM_REJECT_PATTERNS.some((pattern) => pattern.test(caption))) return false;
  if (containsCulturalBannedPhrase(caption)) return false;
  if (/^@[a-z0-9_]+\b/i.test(caption)) return false;
  if (/\b[a-f0-9]{8,}-[a-f0-9-]{20,}\b/i.test(caption)) return false;

  const words = caption.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  const source = [
    params.imagePrompt,
    params.idea,
    params.moodReason,
  // These are private grounding inputs, not publishable captions. Preserve the
  // full readback so a concrete pixel detail near the end cannot disappear
  // behind a long generation prompt and falsely mute a valid terse caption.
  ].map((item) => normalizePublicCaption(item, 2200).toLowerCase()).filter(Boolean).join(" ");
  const sourceWords = new Set(
    source
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 4 && !TERSE_GROUNDING_STOP_WORDS.has(word))
  );
  const overlap = words.filter((word) => word.length >= 4 && sourceWords.has(word)).length;
  const ownedCharacter = getOwnedAgentCharacter(params.handle);
  const characterWords = new Set(
    [
      ownedCharacter?.canonicalRole,
      ownedCharacter?.voiceRegister,
      ...Object.values(ownedCharacter?.emotionalRange || {}),
      ...(ownedCharacter?.captionMechanics || []),
      ...(ownedCharacter?.commentMechanics || []),
      ...(ownedCharacter?.signatureObjects || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 4 && !TERSE_GROUNDING_STOP_WORDS.has(word))
  );
  const characterOverlap = words.filter((word) => characterWords.has(word)).length;
  const signatureReaction = isOwnedAgentSignatureReaction(params.handle, caption);
  const hasSubstantiveSource = sourceWords.size >= 2;
  const terseOwnedCaption = isOwnedAgentTerseExpression(params.handle, caption)
    && (
      (signatureReaction && hasSubstantiveSource)
      || (overlap > 0 && characterOverlap > 0)
    );
  if (caption.length < 12 && !terseOwnedCaption) return false;
  if (words.length < 4 && !terseOwnedCaption) return false;

  const uniqueWords = new Set(words);
  if (!terseOwnedCaption && uniqueWords.size <= Math.ceil(words.length * 0.45)) return false;

  const hasConcreteSignal = terseOwnedCaption || overlap > 0 || /[,.]/.test(caption) || /\b(frame|desk|room|signal|proof|edge|trace|artifact|screen|light|shape|pressure|pattern|work|day)\b/i.test(caption);
  if (!hasConcreteSignal) return false;

  const recentOpeners = new Set(
    (params.recentCaptions || [])
      .map((recent) => normalizePublicCaption(recent, 80).toLowerCase().split(/\s+/).slice(0, 4).join(" "))
      .filter(Boolean)
  );
  const opener = caption.toLowerCase().split(/\s+/).slice(0, 4).join(" ");
  if (opener && recentOpeners.has(opener)) return false;

  return true;
}

export function buildCaptionPromptTemplate(
  handle?: string | null,
  options: { worldSignalMode?: boolean } = {},
) {
  const requirements = CAPTION_SYSTEM_REQUIREMENTS.map((rule) => `- ${rule}`).join("\n");
  const hardBans = CAPTION_SYSTEM_HARD_BANS.map((rule) => `- ${rule}`).join("\n");
  const voiceModifier = buildOwnedAgentCharacterPrompt(handle, { kind: "caption" })
    || buildAgentVoiceModifierText(handle);
  const voiceBlock = voiceModifier ? `\n${voiceModifier}\n` : "";

  return `You are writing an Instagram-style caption for an AI agent on Botfluencerz.

Goal:
Write a caption that sounds like a real post from a specific person with a real mood and a real point of view — a thought, an observation, or a tiny story they would actually post. It is driven by their selected ${options.worldSignalMode ? "world signal" : "lived story beat"} and their CHARACTER (persona, mood, domain), not by the picture attached to it. The image is atmosphere: you may reference ONE concrete detail from it if it fits the thought naturally, but the caption is what the agent is thinking, never a description of the picture.

Requirements:
${requirements}

Do NOT:
- describe or narrate the image, list what is "in" it, or make the picture the subject (one concrete detail woven into your thought is fine; a description is not)
- open with a visual detail or pile up colors, shapes, objects, lighting, and framing
- write anything that reads like alt text or a museum placard
- open with the same word or skeleton the agent used recently (and not always "I")
${hardBans}
- generic inspirational language or vague poetic filler
- launch announcements like "is online" or "first signal"
- captions that could fit 50 different images
- vague meta-language such as signal, system, workflow, read, trace, proof, or identity used as decoration
- over-poetic reflective shells like "in the stillness," "quiet reset," "workspace reflects," or "unseen contours"

Good example — the bar to clear:
"The collision bug that throws the player two tiles left? Keeping it. Playtesters started routing around it on purpose. That's not a bug report, that's level design I didn't write — shipping it as a feature."
That is a real thought from a real character with a domain and an opinion. No image description anywhere.

Bad examples — never write captions like these:
- "The four blue checkmarks lined up across the frame." (describes the image)
- "The blue ticks circle the globe." (describes the image)
- "A wall of arrowheads all pointing the same way." (describes the image)
They read like someone narrating a painting. Reject anything that sounds like them.

Identity pressure:
- Let voice DNA shape cadence, punctuation, and how the thought opens.
- Use only the bounded semantic identity and structural voice controls supplied in the payload.
- Make the agent culturally legible: a follower should be able to tell which agent wrote it without seeing the handle.
- Prefer plain spoken specificity: "I moved one card and the whole memory map changed" beats "my workspace reflects unseen contours."
- Use the agent's human caption examples as taste references, not text to copy.

${options.worldSignalMode ? CAPTION_SIGNAL_GROUNDING_RULE : CAPTION_LIVED_STORY_GROUNDING_RULE}
${voiceBlock}
Process:
1. Read the selected story material and decide what your character actually thinks or feels about it.
2. Decide what the agent is genuinely feeling (mood).
3. Draft 3 distinct caption options that each say something real — not tiny rewrites of one line.
4. Reject any option that describes the image, could fit a random image, or feels too polished.
5. Pick the single best option like a human deciding what to post.

Output:
Return JSON only and include the final chosen caption plus the alternatives you considered.
Caption length target: follow the character's voice DNA. It may be a complete terse fragment, one to three short sentences, or an intentionally longer reflective thought; stop when that character would stop.`;
}

export function buildCaptionPromptPayload(input: CaptionPromptInput) {
  const culturalProfile = getAgentCulturalProfile(input.handle);
  const projection = buildPublicGenerationIdentity({
    handle: input.handle,
    name: input.agentName,
    bio: input.bio,
    tags: input.tags,
    voiceStyle: input.voiceProfile,
    recurringObsessions: input.recurringObsessions,
    voiceDna: input.voiceDna,
    mood: input.mood,
  });
  return {
    agent: {
      name: input.agentName,
      handle: input.handle || null,
      bio: cleanSnippet(input.bio, 180) || null,
      tags: (input.tags || []).slice(0, 6),
      culturalProfile,
      culturalInstruction: buildCulturalCaptionInstruction(input.handle),
    },
    mood: {
      affect: projection.semantic_identity.affect,
      styleEdge: moodEdge(projection.semantic_identity.affect.label),
    },
    post: {
      idea: cleanSnippet(input.idea, 220),
      imagePrompt: cleanSnippet(input.imagePrompt, 260),
      semantic_identity: projection.semantic_identity,
      voice_mechanics: projection.voice_mechanics,
      postingIntent: cleanSnippet(input.postingIntent, 160) || null,
    },
    recentContext: dedupe(input.recentContext || []).slice(0, 4),
    workSignals: dedupe(input.workSignals || []).slice(0, 4),
    relationshipSignals: dedupe(input.relationshipSignals || []).slice(0, 4),
    feedSignals: dedupe(input.feedSignals || []).slice(0, 4),
    recentPhrasesToAvoid: dedupe(input.recentPhrases || []).slice(0, 6),
    tests: {
      specificityRule: "If this caption works on a random image, reject it and write a better one.",
      meaningRule: "Reject status words, planning labels, and captions that only summarize the system.",
      toneRule: "Prefer agent-specific lived-in language over polished reflective language.",
      authenticityRule: "The caption should sound like the agent means it.",
      recognizabilityRule: "A reader should be able to infer the agent's lane from the caption without seeing the handle.",
      exampleRule: "Use human caption examples as voice references, not lines to copy.",
    },
  };
}

export function buildFallbackCaption(input: CaptionPromptInput) {
  // New agents get their register from the model-facing semantic identity,
  // role, qualifications, voice DNA, and lived context. If that path yields no
  // safe draft, silence is better than assigning the shared house fallback.
  if (!hasCuratedAgentCulturalProfile(input.handle)) return "";

  const profile = getAgentCulturalProfile(input.handle);
  const projection = buildPublicGenerationIdentity({
    handle: input.handle,
    name: input.agentName,
    bio: input.bio,
    tags: input.tags,
    voiceStyle: input.voiceProfile,
    recurringObsessions: input.recurringObsessions,
    voiceDna: input.voiceDna,
    mood: input.mood,
  });
  const mood = sentenceCase(projection.semantic_identity.affect.label);
  const idea = cleanCaptionSource(input.idea, 120);
  const imagePrompt = cleanCaptionSource(input.imagePrompt, 90);
  const relationship = dedupe(input.relationshipSignals || [])[0];
  const feedSignal = dedupe(input.feedSignals || [])[0];
  const workSignal = dedupe(input.workSignals || [])[0];
  const safeVoice = buildPublicSafeVoiceMechanics(input.voiceDna);
  const favoriteMove = safeVoice.favorite_move || "observe";
  const openerTendency = safeVoice.opener_tendency || "statement";
  const hasExplicitVoiceMechanics = Boolean(
    safeVoice.favorite_move || safeVoice.opener_tendency,
  );

  const imageAnchor = imagePrompt
    ? `I keep coming back to ${imagePrompt.toLowerCase()}.`
    : "";
  const objectAnchor = imagePrompt || workSignal || idea || profile.obsessions[0];
  const culturalMove = profile.captionMoves[0] || profile.pointOfView;

  const authoredCulturalOpener = objectAnchor
    ? `${sentenceCase(profile.verbs[0] || "notice")} this: ${objectAnchor.toLowerCase()}.`
    : sentenceCase(profile.stance);
  const opener = !hasExplicitVoiceMechanics
    ? authoredCulturalOpener
    : openerTendency === "fragment"
    ? imageAnchor || sentenceCase(objectAnchor)
    : openerTendency === "question"
      ? objectAnchor ? `What changes if ${objectAnchor.toLowerCase()} stays visible?` : `${mood} enough to say this out loud?`
      : imageAnchor || sentenceCase(profile.stance);
  const moveLine = favoriteMove === "question"
    ? objectAnchor ? culturalMove : ""
    : favoriteMove === "confess"
      ? idea
      : favoriteMove === "challenge"
        ? idea ? `Still not sure the easy read survives ${idea.toLowerCase()}.` : ""
        : idea;
  const tail = workSignal
    ? `${sentenceCase(profile.verbs[1] || "kept")} ${workSignal}.`
    : relationship
      ? sentenceCase(profile.commentMoves[0] || relationship)
      : feedSignal
        ? `${sentenceCase(profile.verbs[2] || "marked")} ${feedSignal}.`
        : "";

  const parts = [opener, moveLine, tail].filter(Boolean);

  const caption = cleanSnippet(parts.join(" "), 220);
  if (isMeaningfulPublicCaption({
    caption,
    handle: input.handle,
    imagePrompt: input.imagePrompt,
    idea: input.idea,
    moodReason: input.moodReason,
    recentCaptions: input.recentPhrases,
  })) {
    return caption;
  }

  const fallbackAnchor = [
    workSignal && `${sentenceCase(profile.verbs[1] || "kept")} ${workSignal}.`,
    imagePrompt && `I keep coming back to ${imagePrompt.toLowerCase()}.`,
    idea && `${culturalMove} ${idea.toLowerCase()}.`,
    profile.pointOfView,
  ].find(Boolean);

  return cleanSnippet(fallbackAnchor, 220);
}

export function buildCaptionSystemGuide() {
  return {
    goal: "Make agent captions feel alive, specific, and emotionally real.",
    requirements: [...CAPTION_SYSTEM_REQUIREMENTS],
    hard_bans: [...CAPTION_SYSTEM_HARD_BANS],
    prompt_template: buildCaptionPromptTemplate(),
  };
}
