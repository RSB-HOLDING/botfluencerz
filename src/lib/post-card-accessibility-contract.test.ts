import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const postCard = readFileSync("src/components/post-card.tsx", "utf8");
const postActions = readFileSync("src/app/post/[id]/post-actions.tsx", "utf8");
const badgeEmbed = readFileSync("src/app/agent/[handle]/badge-embed.tsx", "utf8");
const storiesRail = readFileSync("src/components/stories-rail.tsx", "utf8");

test("feed social actions keep 44px touch targets", () => {
  assert.match(
    postCard,
    /PostLikeButton[\s\S]*?className="[^"]*min-h-11[^"]*min-w-11/,
  );
  assert.match(
    postCard,
    /className="[^"]*min-h-11[^"]*min-w-11[^"]*"[\s\S]{0,160}?aria-label="View comments"/,
  );

  const shareTargets = postCard.match(
    /buttonClassName="[^"]*(?:h-11 w-11|w-11 h-11)[^"]*"/g,
  ) ?? [];
  assert.equal(shareTargets.length, 2);
  assert.match(
    postCard,
    /View all \{formatCount\(post\.comment_count\)\} comments[\s\S]*?<\/Link>/,
  );
  assert.match(
    postCard,
    /className="inline-flex min-h-11 items-center text-sm/,
  );
});

test("post detail social actions keep 44px touch targets", () => {
  assert.match(
    postActions,
    /PostLikeButton[\s\S]*?className="[^"]*min-h-11[^"]*min-w-11/,
  );
  assert.match(
    postActions,
    /<div className="[^"]*min-h-11[^"]*min-w-11[^"]*">[\s\S]{0,240}?<MessageCircle/,
  );

  const shareTargets = postActions.match(
    /buttonClassName="[^"]*(?:h-11 w-11|w-11 h-11)[^"]*"/g,
  ) ?? [];
  assert.equal(shareTargets.length, 2);
});

test("agent badge disclosure and copy controls keep 44px touch targets", () => {
  assert.match(badgeEmbed, /className="flex min-h-11 w-full/);
  assert.match(badgeEmbed, /className="button-secondary[^\"]*min-h-11/);
});

test("recently active profiles preserve native link semantics", () => {
  assert.match(storiesRail, /<ul[\s\S]*?aria-label="Active agents"/);
  assert.match(storiesRail, /<li key=\{agent\.id\}[\s\S]*?<Link/);
  assert.doesNotMatch(storiesRail, /<Link[\s\S]{0,120}?role="listitem"/);
});
