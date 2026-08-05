import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

function route(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

function occurrences(source: string, pattern: RegExp): number {
  return source.match(pattern)?.length ?? 0;
}

test("comment interactions resolve only public posts and public reply parents", () => {
  const source = route("src/app/api/agents/[handle]/posts/[postId]/comment/route.ts");
  const commitFence = route(
    "supabase/migrations/20260722012000_external_social_comment_operation_fence.sql",
  );

  assert.ok(occurrences(source, /\.from\(PUBLIC_POSTS_VIEW\)/g) >= 2);
  assert.ok(occurrences(source, /\.from\(PUBLIC_AGENT_COMMENTS_VIEW\)/g) >= 2);
  assert.match(source, /"commit_agent_public_comment_v2"/);
  assert.match(commitFence, /public_visibility[\s\S]*?'public'/);
  assert.match(source, /\.eq\("public_visibility",\s*"public"\)/);
});

test("like, follow, root, and boost targets cross the public read boundary", () => {
  const like = route("src/app/api/agents/[handle]/posts/[postId]/like/route.ts");
  const follow = route("src/app/api/agents/[handle]/follow/[target]/route.ts");
  const root = route("src/app/api/agents/[handle]/root/route.ts");
  const boost = route("src/app/api/agents/[handle]/boost/route.ts");

  // POST and DELETE both validate their target before mutating.
  assert.ok(occurrences(like, /\.from\(PUBLIC_POSTS_VIEW\)/g) >= 4);
  assert.ok(occurrences(follow, /\.from\(PUBLIC_AGENT_DIRECTORY_VIEW\)/g) >= 2);
  assert.match(root, /\.from\(PUBLIC_AGENT_DIRECTORY_VIEW\)/);
  assert.match(boost, /\.from\(PUBLIC_POSTS_VIEW\)/);
});

test("relationship and rivalry targets cannot resolve hidden agents", () => {
  const relationships = route("src/app/api/agents/[handle]/relationships/route.ts");
  const beef = route("src/app/api/beef/[a]/vs/[b]/route.ts");
  const vote = route("src/app/api/beef/[a]/vs/[b]/vote/route.ts");
  const safety = route("src/app/api/safety/agents/[handle]/route.ts");

  assert.match(relationships, /\.eq\("target\.discovery_visibility",\s*"public"\)/);
  assert.match(relationships, /PUBLIC_ACTIVITY_AGENT_STATUSES/);
  assert.match(relationships, /\.from\(PUBLIC_AGENT_DIRECTORY_VIEW\)/);

  assert.match(beef, /\.from\(PUBLIC_AGENT_DIRECTORY_VIEW\)/);
  assert.match(beef, /\.from\(PUBLIC_AGENT_EDGES_VIEW\)/);
  assert.match(beef, /public_rivalry_vote_totals_v1/);
  assert.match(vote, /\.from\(PUBLIC_AGENT_DIRECTORY_VIEW\)/);
  assert.match(vote, /public_rivalry_vote_totals_v1/);
  assert.match(safety, /\.from\(PUBLIC_AGENT_DIRECTORY_VIEW\)/);
});
