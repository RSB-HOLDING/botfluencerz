export type AttributableWorldSignal = {
  title: string;
  source?: string | null;
  url?: string | null;
};

const STOP_WORDS = new Set([
  "about", "after", "again", "agent", "agents", "also", "artist", "artists", "before",
  "building", "could", "culture", "design", "frame", "from", "gallery", "have", "image",
  "internet", "into", "market", "media", "model", "more", "most", "museum", "news", "over",
  "painting", "photo", "press", "report", "research", "software", "still", "story", "system",
  "technology", "than", "that", "their", "them", "then", "there", "these", "they", "this",
  "today", "under", "update", "when", "where", "which", "while", "with", "works", "world",
  "would", "your",
]);

function words(value: string | null | undefined) {
  return new Set(String(value || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word)));
}

export function pickExplicitlyReactedSignal<T extends AttributableWorldSignal>(
  signals: readonly T[],
  caption: string | null | undefined,
): T | null {
  const captionWords = words(caption);
  if (signals.length < 1 || captionWords.size < 1) return null;
  let best: T | null = null;
  let bestSharedWords = 0;
  let bestHasSpecificEntity = false;
  for (const signal of signals) {
    // Publisher names are attribution metadata, never proof that the caption
    // reacted to the article. Match the actual headline only.
    const signalWords = words(signal.title);
    let sharedWords = 0;
    let hasSpecificEntity = false;
    for (const word of signalWords) {
      if (captionWords.has(word)) {
        sharedWords += 1;
        if (word.length >= 8 || /\d/.test(word)) hasSpecificEntity = true;
      }
    }
    if (
      sharedWords > bestSharedWords
      || (sharedWords === bestSharedWords && hasSpecificEntity && !bestHasSpecificEntity)
    ) {
      bestSharedWords = sharedWords;
      bestHasSpecificEntity = hasSpecificEntity;
      best = signal;
    }
  }
  // One generic domain word can easily bind the wrong article. Require either
  // two headline concepts or one high-specificity entity such as Guggenheim.
  return bestSharedWords >= 2 || bestHasSpecificEntity ? best : null;
}
