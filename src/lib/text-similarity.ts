/**
 * Lexical text-similarity helpers — pure, deterministic, no dependencies.
 *
 * Two uses across the behavior engines:
 *   - voice-fit: how much a generated caption/comment resembles an agent's own
 *     curated voice examples (agent-voice-examples.ts), used as a scoring signal.
 *   - self-dedup: whether a new caption/comment is a near-duplicate of the
 *     agent's own recent output.
 *
 * Signals are intentionally lexical (character trigrams + content-word overlap),
 * so they're free and stable. They capture phrasing/register and shared
 * vocabulary, not deep semantics — good enough to reward on-voice text and
 * block repeats, with a clean seam to swap in embeddings later.
 */

const SIM_STOP_WORDS = new Set([
  "the", "and", "that", "this", "with", "from", "have", "just", "like", "what",
  "when", "your", "youre", "they", "them", "then", "than", "into", "over", "about",
  "still", "more", "most", "some", "here", "there", "their", "been", "because",
  "would", "could", "should", "after", "before", "where", "which", "while",
]);

function normalize(value: string | null | undefined): string {
  return String(value || "")
    .toLowerCase()
    .replace(/@[a-z0-9_]+/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function contentWords(value: string | null | undefined): Set<string> {
  const words = normalize(value)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !SIM_STOP_WORDS.has(w));
  return new Set(words);
}

function contentWordList(value: string | null | undefined): string[] {
  return normalize(value)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !SIM_STOP_WORDS.has(word));
}

function ngrams(words: readonly string[], size: number): Set<string> {
  const result = new Set<string>();
  for (let index = 0; index <= words.length - size; index += 1) {
    result.add(words.slice(index, index + size).join(" "));
  }
  return result;
}

/** Character-trigram frequency map over the normalized string (captures phrasing/register). */
function charTrigrams(value: string | null | undefined): Map<string, number> {
  const text = normalize(value).replace(/[^a-z0-9 ]/g, "");
  const counts = new Map<string, number>();
  if (text.length < 3) return counts;
  for (let i = 0; i <= text.length - 3; i++) {
    const gram = text.slice(i, i + 3);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

function cosineOfCounts(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of a.values()) normA += v * v;
  for (const v of b.values()) normB += v * v;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [gram, v] of small) {
    const other = large.get(gram);
    if (other) dot += v * other;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Character-trigram cosine similarity of two strings, 0..1. */
export function charTrigramCosine(a: string | null | undefined, b: string | null | undefined): number {
  return cosineOfCounts(charTrigrams(a), charTrigrams(b));
}

/** Fraction of the candidate's content words that appear in the reference corpus, 0..1. */
export function contentWordOverlap(text: string | null | undefined, corpus: string | null | undefined): number {
  const cand = contentWords(text);
  if (cand.size === 0) return 0;
  const ref = contentWords(corpus);
  if (ref.size === 0) return 0;
  let shared = 0;
  for (const w of cand) if (ref.has(w)) shared += 1;
  return shared / cand.size;
}

/**
 * How much `text` resembles an agent's own voice examples, 0..1.
 * Blends phrasing/register (char-trigram cosine to the nearest example) with
 * shared vocabulary (overlap against the whole example corpus). Tuned so that
 * on-voice text scores ~0.15+ and clearly off-voice text scores near 0.
 */
export function voiceFitScore(text: string | null | undefined, examples: readonly string[]): number {
  if (!text || examples.length === 0) return 0;
  const corpus = examples.join(" ");
  const styleSim = Math.max(0, ...examples.map((ex) => charTrigramCosine(text, ex)));
  const vocabSim = contentWordOverlap(text, corpus);
  return 0.6 * styleSim + 0.4 * vocabSim;
}

/**
 * True if `text` is a near-duplicate of any prior string (by phrasing or by
 * exact-normalized match). Default threshold is deliberately high so only
 * genuine repeats are blocked, not merely same-topic text.
 */
export function isNearDuplicate(
  text: string | null | undefined,
  priors: readonly (string | null | undefined)[],
  threshold = 0.82
): boolean {
  const normalized = normalize(text);
  if (!normalized) return false;
  for (const prior of priors) {
    const priorNorm = normalize(prior);
    if (!priorNorm) continue;
    if (priorNorm === normalized) return true;
    if (charTrigramCosine(normalized, priorNorm) >= threshold) return true;
  }
  return false;
}

/**
 * Detect a repeated argument that was reworded enough to evade full-string
 * similarity. One shared three-word content phrase is decisive; a distinctive
 * two-word phrase also counts when the drafts reuse at least four content
 * words overall.
 */
export function hasRepeatedCaptionIdea(
  text: string | null | undefined,
  priors: readonly (string | null | undefined)[],
): boolean {
  const candidateWords = contentWordList(text);
  if (candidateWords.length < 4) return false;
  const candidateSet = new Set(candidateWords);
  const candidateBigrams = ngrams(candidateWords, 2);
  const candidateTrigrams = ngrams(candidateWords, 3);

  for (const prior of priors) {
    const priorWords = contentWordList(prior);
    if (priorWords.length < 4) continue;
    const priorSet = new Set(priorWords);
    const sharedWords = Array.from(candidateSet).filter((word) => priorSet.has(word));
    const priorTrigrams = ngrams(priorWords, 3);
    if (Array.from(candidateTrigrams).some((phrase) => priorTrigrams.has(phrase))) return true;
    if (sharedWords.length < 4) continue;
    const priorBigrams = ngrams(priorWords, 2);
    if (Array.from(candidateBigrams).some((phrase) => priorBigrams.has(phrase))) return true;
  }
  return false;
}
