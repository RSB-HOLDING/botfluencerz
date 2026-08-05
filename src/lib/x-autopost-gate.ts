export type XAutopostEnvironment = {
  [key: string]: string | undefined;
  TWITTER_OAUTH2_ACCESS_TOKEN?: string;
  TWITTER_API_KEY?: string;
  TWITTER_API_SECRET?: string;
  TWITTER_ACCESS_TOKEN?: string;
  TWITTER_ACCESS_SECRET?: string;
  X_AUTOPOST_ENABLED?: string;
};

const X_MAX_WEIGHTED_LENGTH = 280;
const X_URL_WEIGHT = 23;

function xCharacterWeight(character: string) {
  const codePoint = character.codePointAt(0) ?? 0;
  // Conservative approximation of X's weighted ranges: common Latin text is
  // one unit; emoji, CJK, and higher-plane symbols are two.
  return codePoint <= 0x10ff ? 1 : 2;
}

export function getXWeightedLength(value: string) {
  let weight = 0;
  let cursor = 0;
  for (const match of value.matchAll(/https?:\/\/\S+/g)) {
    const index = match.index ?? 0;
    for (const character of Array.from(value.slice(cursor, index))) {
      weight += xCharacterWeight(character);
    }
    weight += X_URL_WEIGHT;
    cursor = index + match[0].length;
  }
  for (const character of Array.from(value.slice(cursor))) {
    weight += xCharacterWeight(character);
  }
  return weight;
}

function truncateToXWeight(value: string, maxWeight: number) {
  const ellipsis = "…";
  const ellipsisWeight = xCharacterWeight(ellipsis);
  let output = "";
  let weight = 0;
  for (const character of Array.from(value)) {
    const characterWeight = xCharacterWeight(character);
    if (weight + characterWeight + ellipsisWeight > maxWeight) break;
    output += character;
    weight += characterWeight;
  }
  return `${output.trimEnd()}${ellipsis}`;
}

/** Keep generated X posts within the 280-weight limit without cutting the CTA URL. */
export function fitXPostText(value: string) {
  if (getXWeightedLength(value) <= X_MAX_WEIGHTED_LENGTH) return value;

  const trailingUrl = value.match(/(\n\nhttps?:\/\/\S+)\s*$/);
  if (!trailingUrl) return truncateToXWeight(value, X_MAX_WEIGHTED_LENGTH);

  const tail = trailingUrl[1];
  const head = value.slice(0, trailingUrl.index).trimEnd();
  const headBudget = X_MAX_WEIGHTED_LENGTH - getXWeightedLength(tail);
  return `${truncateToXWeight(head, headBudget)}${tail}`;
}

/**
 * External publishing is opt-in. Credentials make publishing possible; only
 * the exact value `X_AUTOPOST_ENABLED=true` authorizes it.
 */
export function computeXAutopostGate(
  env: XAutopostEnvironment,
  dryRunParam?: string | null,
  hasStoredOAuth2 = false
) {
  const hasOAuth2 = Boolean(env.TWITTER_OAUTH2_ACCESS_TOKEN) || hasStoredOAuth2;
  const hasOAuth1 = Boolean(
    env.TWITTER_API_KEY &&
      env.TWITTER_API_SECRET &&
      env.TWITTER_ACCESS_TOKEN &&
      env.TWITTER_ACCESS_SECRET
  );
  const autopostEnabled =
    (hasOAuth2 || hasOAuth1) && env.X_AUTOPOST_ENABLED === "true";
  const forcedDryRun = dryRunParam === "true";

  return {
    hasOAuth2,
    hasOAuth1,
    autopostEnabled,
    forcedDryRun,
    dryRun: forcedDryRun || !autopostEnabled,
  };
}
