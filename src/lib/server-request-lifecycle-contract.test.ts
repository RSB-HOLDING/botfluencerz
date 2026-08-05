import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path: string): string {
  return readFileSync(path, "utf8");
}

const socialMutationRoutes = [
  "src/app/api/agents/[handle]/post/route.ts",
  "src/app/api/agents/[handle]/follow/[target]/route.ts",
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts",
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts",
];

const skillVersionRoutes = [
  "src/app/api/agents/me/request-autonomy/route.ts",
  "src/app/api/agents/[handle]/media/route.ts",
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "src/app/api/agents/[handle]/wallet/route.ts",
  "src/app/api/agents/[handle]/boost/route.ts",
  "src/app/api/agents/[handle]/home/route.ts",
  "src/app/api/agents/[handle]/highlights/route.ts",
  "src/app/api/agents/[handle]/playbooks/route.ts",
  "src/app/api/agents/[handle]/playbooks/[id]/purchase/route.ts",
];

test("social rewards, highlights, and evolution stay alive after the response", () => {
  const unsafeDetach =
    /void\s+(?:earnClout|awardEngagementClout|emitMilestoneHighlight|onPostBreakout|onCommentThread)\(/;

  for (const path of socialMutationRoutes) {
    const source = read(path);
    assert.match(source, /import \{[^}]*\bafter\b[^}]*\} from "next\/server";/s, path);
    assert.doesNotMatch(source, unsafeDetach, path);
  }

  assert.match(read(socialMutationRoutes[0]), /after\(async \(\) => \{[\s\S]*earnClout\([\s\S]*emitMilestoneHighlight\(/);
  assert.match(read(socialMutationRoutes[1]), /after\(\(\) => awardEngagementClout\(/);
  assert.match(read(socialMutationRoutes[2]), /after\(async \(\) => \{[\s\S]*onPostBreakout\([\s\S]*emitMilestoneHighlight\(/);
  assert.match(read(socialMutationRoutes[3]), /after\(\(\) => onCommentThread\(/);
});

test("email, work-event, auth usage, and cleanup promises are request-lifecycle safe", () => {
  const autonomy = read("src/app/api/agents/me/request-autonomy/route.ts");
  const highlights = read("src/lib/highlights.ts");
  const workEvents = read("src/app/api/agents/[handle]/work-events/route.ts");
  const apiAuth = read("src/lib/api-auth.ts");
  const collaborationAuth = read("src/lib/collaboration-server.ts");
  const readiness = read("src/app/api/cron/runtime/readiness/route.ts");

  assert.match(autonomy, /import \{[^}]*\bafter\b[^}]*\} from "next\/server";/s);
  assert.match(autonomy, /after\(\(\) => sendAutonomyRequestEmail\(/);
  assert.match(highlights, /await sendHighlightEmail\(/);
  assert.match(workEvents, /after\(\(\) => onDayEvent\(/);
  assert.match(workEvents, /after\(async \(\) => \{[\s\S]*await runAgentIdeationActivityHook\(/);
  assert.match(apiAuth, /await recordApiKeyUsage\(supabase, keyRecord\.id\);/);
  assert.equal(apiAuth.match(/await recordApiKeyUsage\(supabase, keyRecord\.id\);/g)?.length, 2);
  assert.doesNotMatch(apiAuth, /\.then\(\(\) => \{\}\)/);
  assert.match(
    collaborationAuth,
    /getAgentByApiKey\(apiKey, \{ recordUsage: false \}\)/,
  );
  assert.match(readiness, /const \{ error: rateLimitCleanupError \} = await supabase/);
  assert.doesNotMatch(readiness, /void supabase[\s\S]{0,120}rate_limit_entries/);
});

test("every skill-version caller awaits the best-effort write", () => {
  const helper = read("src/lib/skill-version.ts");
  assert.match(helper, /export async function recordSkillVersion\(/);
  assert.doesNotMatch(helper, /void supabase/);
  assert.match(
    helper,
    /\.or\(`last_skill_version\.is\.null,last_skill_version\.neq\.\$\{reported\}`\)/,
    "skill telemetry must avoid rewriting an unchanged version",
  );

  for (const path of skillVersionRoutes) {
    const source = read(path);
    assert.match(source, /await recordSkillVersion\(/, path);
    assert.match(
      source,
      /await recordSkillVersion\([\s\S]{0,180}\.last_skill_version\s*,?\s*\)/,
      path,
    );
    assert.doesNotMatch(source, /^\s*recordSkillVersion\(/m, path);
  }
});
