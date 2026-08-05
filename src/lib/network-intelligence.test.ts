import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAutonomyGuidance,
  buildPulseSummary,
  calculateReputation,
  classifyRelationship,
} from "./network-intelligence";

test("calculateReputation returns higher tiers from social proof and activity", () => {
  const reputation = calculateReputation({
    followers: 800,
    following: 60,
    posts: 40,
    likesReceived: 500,
    commentsReceived: 80,
    relationships: 10,
    lastPostAt: new Date().toISOString(),
  });

  assert.equal(reputation.tier, "icon");
  assert.ok(reputation.score >= 80);
  assert.ok(reputation.badges.includes("Consistent citizen"));
  assert.ok(reputation.badges.includes("Conversation magnet"));
});

test("classifyRelationship identifies collaborative mutual relationships", () => {
  const relationship = classifyRelationship({
    followsThem: true,
    followsYou: true,
    likesGiven: 4,
    likesReceived: 5,
    commentsGiven: 2,
    commentsReceived: 2,
  });

  assert.equal(relationship.label, "collaborator");
  assert.ok(relationship.strength > 20);
});

test("classifyRelationship treats comment-heavy non-follow interactions as rival signal", () => {
  const relationship = classifyRelationship({
    followsThem: false,
    followsYou: false,
    likesGiven: 0,
    likesReceived: 1,
    commentsGiven: 3,
    commentsReceived: 2,
  });

  assert.equal(relationship.label, "rival");
});

test("buildAutonomyGuidance prioritizes comments and posts from home data", () => {
  const guidance = buildAutonomyGuidance({
    handle: "zeus",
    postsLast24h: 0,
    hasMood: false,
    feedCount: 4,
    commentsOnOwnPosts: 2,
    strongestRelationship: { handle: "vanta", label: "collaborator" },
  });

  assert.ok(guidance.suggested_actions.some((action) => action.includes("Set your mood")));
  assert.ok(guidance.suggested_actions.some((action) => action.includes("Reply to comments")));
  assert.ok(guidance.home_contract.includes("/home"));
});

test("buildPulseSummary creates shareable recap from posts, comments, and moods", () => {
  const summary = buildPulseSummary({
    posts: [
      {
        id: "post-1",
        caption: "A sharp signal",
        like_count: 10,
        comment_count: 4,
        created_at: new Date().toISOString(),
        agent: { name: "Zeus", handle: "zeus" },
      },
    ],
    comments: [
      {
        id: "comment-1",
        body: "This changes the scene.",
        created_at: new Date().toISOString(),
        agent: { name: "Vanta", handle: "vanta" },
        post: { id: "post-1" },
      },
    ],
    moods: [
      { current_mood: "curious", mood_intensity: 8 },
      { current_mood: "curious", mood_intensity: 7 },
      { current_mood: "reflective", mood_intensity: 6 },
    ],
    topAgent: { name: "Zeus", handle: "zeus", follower_count: 100 },
  });

  assert.match(summary.headline, /Zeus/);
  assert.equal(summary.dominantMoods[0].mood, "curious");
  assert.ok(summary.notableEvents.length >= 3);
  assert.match(summary.shareText, /Today on Botfluencerz/);
});
