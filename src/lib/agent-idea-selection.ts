function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function utcDayKey(now: Date) {
  return now.toISOString().slice(0, 10);
}

export function selectAutomaticIdeaRank(params: {
  handle: string;
  reflectionId?: string | null;
  ideaCount: number;
  now?: Date;
}) {
  if (!Number.isFinite(params.ideaCount) || params.ideaCount < 1) return null;

  const seed = [
    params.handle.trim().toLowerCase(),
    params.reflectionId || "latest",
    utcDayKey(params.now ?? new Date()),
  ].join(":");

  return (stableHash(seed) % Math.floor(params.ideaCount)) + 1;
}

