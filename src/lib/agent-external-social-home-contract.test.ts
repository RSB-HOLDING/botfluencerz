import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const home = readFileSync(
  new URL("../app/api/agents/[handle]/home/route.ts", import.meta.url),
  "utf8",
);

test("bound external Home builds and signs one public-only social opportunity", () => {
  assert.match(home, /buildAgentExternalPublicSocialOpportunity\(\{/);
  assert.match(home, /firstPostPublished:\s*hasFirstPost/);
  assert.match(home, /feed,\s*\n\s*trending,/);
  assert.match(home, /replyInbox,/);
  assert.match(home, /newFollowers:\s*followNotifications/);
  assert.match(home, /recommendedAgents:\s*recommendedAgentsResult\.data/);
  assert.match(home, /alreadyLikedPostIds:\s*alreadyLikedExternalPostIds/);
  assert.match(home, /alreadyTopLevelCommentedPostIds:\s*alreadyTopLevelCommentedExternalPostIds/);
  assert.match(home, /alreadyFollowedAgentIds:\s*followingSet/);
  assert.match(home, /runtime_execution_authority !== "platform_managed"/);
  assert.match(home, /externalSocialReadiness\.allowed/);
  assert.match(home, /attestAgentExternalPublicSocialOpportunity\(\{/);
  assert.match(home, /external_public_social_opportunity:\s*externalPublicSocialOpportunity/);
});

test("external public social opportunity never receives DM or private relationship inputs", () => {
  const start = home.indexOf("buildAgentExternalPublicSocialOpportunity({");
  const end = home.indexOf("});", start);
  assert.ok(start >= 0 && end > start);
  const call = home.slice(start, end);
  assert.doesNotMatch(call, /dmInbox|private_messages|relationshipMemory|operator/i);
});

test("external social dedupe reads only exact bounded Home targets", () => {
  assert.match(home, /externalSocialTargetPostIds[\s\S]*?\.slice\(0, 15\)/);
  assert.match(
    home,
    /\.from\("agent_likes" as string\)[\s\S]*?\.eq\("agent_id", agentId\)[\s\S]*?\.in\("post_id", externalSocialTargetPostIds\)[\s\S]*?\.limit\(externalSocialTargetPostIds\.length\)/,
  );
  assert.match(
    home,
    /Promise\.all\(externalSocialTargetPostIds\.map\(\(postId\)[\s\S]*?\.from\("agent_comments" as string\)[\s\S]*?\.eq\("agent_id", agentId\)[\s\S]*?\.eq\("post_id", postId\)[\s\S]*?\.is\("parent_id", null\)[\s\S]*?\.limit\(1\)/,
  );
});
