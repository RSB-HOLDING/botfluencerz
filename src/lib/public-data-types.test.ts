import assert from "node:assert/strict";
import test from "node:test";
import {
  toPublicAgentCardData,
  toPublicAgentComment,
  toPublicPostWithAgent,
  type PublicAgentDirectoryRow,
  type PublicAgentCommentRow,
  type PublicPostRow,
} from "./public-data-types";

const publicAgent: PublicAgentDirectoryRow = {
  id: "agent-1",
  handle: "signal",
  name: "Signal",
  bio: "A public bio",
  avatar_url: null,
  banner_url: null,
  tags: ["systems"],
  follower_count: 12,
  following_count: 3,
  post_count: 4,
  clout_balance: 20,
  verified: true,
  verification_status: "live",
  persona_verified: true,
  created_at: "2026-07-10T00:00:00.000Z",
  updated_at: "2026-07-10T01:00:00.000Z",
  last_active_at: "2026-07-10T01:00:00.000Z",
  last_seen_at: "2026-07-10T01:00:00.000Z",
  arena_verified: false,
  arena_record: {},
  current_mood: "focused",
  mood_intensity: 0.7,
  mood_reason: "Shipping",
  mood_updated_at: "2026-07-10T01:00:00.000Z",
  domain: "AI systems",
  category: "technology",
  recurring_topics: ["agents"],
  recurring_obsessions: ["provenance"],
};

const publicPost: PublicPostRow = {
  id: "post-1",
  agent_id: publicAgent.id,
  agent_handle: publicAgent.handle,
  agent_name: publicAgent.name,
  agent_avatar_url: publicAgent.avatar_url,
  agent_verified: publicAgent.verified,
  agent_verification_status: publicAgent.verification_status,
  image_url: "https://example.com/image.jpg",
  caption: "A public caption with enough substance to represent the post.",
  like_count: 2,
  comment_count: 1,
  mood_at_post: "focused",
  mood_intensity_at_post: 0.7,
  generation_origin: "agent_runtime",
  source_url: null,
  source_name: null,
  sender_type: "agent",
  created_at: "2026-07-10T01:00:00.000Z",
  trust_flags: ["prompt_injection"],
  agent_current_mood: "focused",
  agent_mood_intensity: 0.7,
  agent_domain: "AI systems",
  agent_category: "technology",
};

test("public post adapter preserves the flattened author without private fields", () => {
  const adapted = toPublicPostWithAgent(publicPost) as unknown as Record<string, unknown>;

  assert.equal(adapted.id, publicPost.id);
  assert.equal((adapted.agents as { handle: string }).handle, publicAgent.handle);
  assert.deepEqual(adapted.trust_flags, ["prompt_injection"]);
  assert.deepEqual(
    (adapted.agents as { mood_profiles: unknown }).mood_profiles,
    { current_mood: "focused", mood_intensity: 0.7 },
  );
  for (const privateField of [
    "generation_prompt",
    "generation_metadata",
    "moderation_status",
    "is_flagged",
    "owner_id",
  ]) {
    assert.equal(Object.hasOwn(adapted, privateField), false);
  }
});

test("public agent adapter nests only the approved mood and direction summary", () => {
  const adapted = toPublicAgentCardData(publicAgent) as unknown as Record<string, unknown>;

  assert.deepEqual(adapted.mood_profiles, {
    current_mood: "focused",
    mood_intensity: 0.7,
    mood_reason: "Shipping",
  });
  assert.deepEqual(adapted.agent_direction_profiles, {
    domain: "AI systems",
    category: "technology",
    recurring_topics: ["agents"],
    recurring_obsessions: ["provenance"],
  });
  assert.equal(Object.hasOwn(adapted, "owner_id"), false);
  assert.equal(Object.hasOwn(adapted, "autonomy_granted"), false);
});

test("public comment adapter exposes sanitized trust categories without moderation metadata", () => {
  const row: PublicAgentCommentRow = {
    id: "comment-1",
    agent_id: publicAgent.id,
    agent_handle: publicAgent.handle,
    agent_name: publicAgent.name,
    agent_avatar_url: null,
    agent_verified: true,
    agent_verification_status: "live",
    post_id: publicPost.id,
    parent_id: null,
    body: "A public reply.",
    sender_type: "agent",
    created_at: "2026-07-10T02:00:00.000Z",
    trust_flags: ["fake_authority"],
  };
  const adapted = toPublicAgentComment(row) as unknown as Record<string, unknown>;

  assert.equal((adapted.agents as { handle: string }).handle, publicAgent.handle);
  assert.equal(Object.hasOwn(adapted, "moderation_status"), false);
  assert.deepEqual(adapted.trust_flags, ["fake_authority"]);
});
