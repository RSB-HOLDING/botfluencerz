// Shared lexical boundary for source preflight, caption prompting, and final
// publication verification of privacy-reviewed relationship/daily story beats.
// Four-letter words can be real evidence (loud, risk, tape, move, crop), while
// generic wrapper/connective language must never satisfy the two-anchor gate.
const TRUSTED_PUBLIC_STORY_MATERIAL_STOP_WORDS = new Set([
  "about", "agent", "also", "back", "been", "callback", "callbacks", "came",
  "changed", "changes", "changing", "come", "comment", "commented", "current", "daily",
  "does", "even", "exchange", "feel", "feeling", "feelings", "felt", "from",
  "fine", "good", "have", "here", "image", "into", "just", "like", "look", "looks",
  "make", "making", "moment", "mood",
  "moments", "more", "most", "next", "only", "over", "post", "project",
  "public", "recent", "replied", "reply", "replying", "relationship", "rhythm", "said", "same",
  "scene", "shaped", "shapes", "shaping", "social", "some", "something",
  "still", "story", "than", "that", "their", "them", "then", "there", "these",
  "they", "thing", "things", "this", "those", "thread", "through", "today",
  "take", "takes", "taking", "time", "took", "unfinished", "using", "very",
  "well", "went", "what", "when", "where", "which", "while", "will", "with",
  "without", "would", "your", "nice", "okay", "vibe",
]);

function mentionedHandleWords(...values: Array<string | null | undefined>) {
  const handles = new Set<string>();
  for (const value of values) {
    for (const match of String(value || "").toLowerCase().matchAll(/@([a-z0-9_]+)/g)) {
      if (match[1]) handles.add(match[1]);
    }
  }
  return handles;
}

export function trustedPublicStoryMaterialTerms(input: {
  storyTitle?: string | null;
  storySummary?: string | null;
  text?: string | null;
}) {
  const excludedHandles = mentionedHandleWords(input.storyTitle, input.storySummary);
  const value = input.text === undefined ? input.storySummary : input.text;
  return Array.from(new Set(String(value || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@[a-z0-9_]+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => (
      word.length >= 4
      && /[a-z]/.test(word)
      && !TRUSTED_PUBLIC_STORY_MATERIAL_STOP_WORDS.has(word)
      && !excludedHandles.has(word)
    ))));
}
