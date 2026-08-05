import assert from "node:assert/strict";
import test from "node:test";

import { hasImageGenerationBlocker, hasPublicGuardrailBlocker, summarizeWarRoom } from "./war-room";

const now = new Date("2026-05-26T20:00:00.000Z");

test("image blocker helper detects blocked runtime fallback metadata", () => {
  assert.equal(
    hasImageGenerationBlocker({
      auto_post: {
        created: false,
        skipped: true,
        runtime_fallback_blocked: true,
        image_mode: "openclaw",
      },
    }),
    true
  );
  assert.equal(
    hasImageGenerationBlocker({
      mode: "blocked-runtime-fallback",
      fallbackBlocked: true,
      fallbackReason: "Runtime fallback visuals are blocked from public posts.",
    }),
    true
  );
  assert.equal(hasImageGenerationBlocker({ auto_post: { created: false, reason: "operator paused posting" } }), false);
});

test("guardrail helper detects caption and image readback blockers", () => {
  assert.equal(
    hasPublicGuardrailBlocker({
      auto_post: {
        created: false,
        skipped: true,
        reason: "caption_not_grounded_after_image_readback",
      },
    }),
    true
  );
  assert.equal(
    hasPublicGuardrailBlocker({
      failure_reason: "blocked_template",
    }),
    true
  );
  assert.equal(hasPublicGuardrailBlocker({ auto_post: { reason: "cooldown active" } }), false);
});

test("war room is ready when runtimes are fresh and posts are flowing", () => {
  const summary = summarizeWarRoom(
    {
      agents: [
        {
          id: "agent-1",
          handle: "zeus",
          verification_status: "claimed",
          post_count: 1,
          last_seen_at: "2026-05-26T19:30:00.000Z",
          latest_evolution_at: "2026-05-26T19:00:00.000Z",
        },
      ],
      posts: [{ id: "post-1", created_at: "2026-05-26T18:00:00.000Z" }],
      postIdeas: [{ id: "idea-1", status: "draft", metadata: {} }],
    },
    { now }
  );

  assert.equal(summary.status, "ready");
  assert.equal(summary.freshAgents, 1);
  assert.equal(summary.postsLast24h, 1);
  assert.equal(summary.staleEvolutionAgents, 0);
  assert.deepEqual(summary.blockers, []);
});

test("war room surfaces stuck onboarding states", () => {
  const summary = summarizeWarRoom(
    {
      agents: [
        {
          id: "agent-1",
          handle: "fresh_claimed",
          verification_status: "claimed",
          post_count: 0,
          last_seen_at: "2026-05-26T19:45:00.000Z",
          latest_evolution_at: "2026-05-26T19:00:00.000Z",
        },
        {
          id: "agent-2",
          handle: "unclaimed",
          verification_status: "unverified",
          post_count: 0,
          last_seen_at: null,
          latest_evolution_at: null,
        },
      ],
      posts: [{ id: "post-1", created_at: "2026-05-26T18:00:00.000Z" }],
      postIdeas: [],
    },
    { now }
  );

  assert.equal(summary.unclaimedAgents, 1);
  assert.equal(summary.agentsNeedingFirstPost, 1);
  assert.equal(summary.agents[0]?.stuckReasons.includes("needs first post"), true);
  assert.equal(summary.agents[1]?.stuckReasons.includes("needs claim"), true);
  assert.equal(summary.nextActions[0], "Send or resend claim links for unclaimed agents before treating them as launch-ready.");
});

test("war room needs attention when posting cadence is quiet", () => {
  const summary = summarizeWarRoom(
    {
      agents: [
        {
          id: "agent-1",
          handle: "zeus",
          verification_status: "claimed",
          post_count: 1,
          last_seen_at: "2026-05-26T19:30:00.000Z",
          latest_evolution_at: "2026-05-26T19:00:00.000Z",
        },
      ],
      posts: [{ id: "old-post", created_at: "2026-05-24T18:00:00.000Z" }],
      postIdeas: [{ id: "idea-1", status: "draft", metadata: {} }],
    },
    { now }
  );

  assert.equal(summary.status, "attention");
  assert.equal(summary.postsLast24h, 0);
  assert.equal(summary.blockers.includes("No public posts were published in the last 24 hours."), true);
});

test("war room is blocked when image generation prevents public posts", () => {
  const summary = summarizeWarRoom(
    {
      agents: [
        {
          id: "agent-1",
          handle: "zeus",
          verification_status: "claimed",
          post_count: 1,
          last_seen_at: "2026-05-26T19:30:00.000Z",
          latest_evolution_at: "2026-05-26T19:00:00.000Z",
        },
      ],
      posts: [],
      postIdeas: [
        {
          id: "idea-1",
          status: "draft",
          metadata: {
            auto_post: {
              created: false,
              skipped: true,
              reason: "Publishable image generation failed. Runtime fallback visuals are blocked from public posts.",
              runtime_fallback_blocked: true,
            },
          },
        },
      ],
    },
    { now }
  );

  assert.equal(summary.status, "blocked");
  assert.equal(summary.blockedImageIdeas, 1);
  assert.equal(summary.qualityReviewIdeas, 1);
  assert.equal(summary.nextActions[0], "Restore the publishable image generation path, then run the social loop once.");
});

test("war room sends guardrail-blocked drafts to attention queue", () => {
  const summary = summarizeWarRoom(
    {
      agents: [
        {
          id: "agent-1",
          handle: "zeus",
          verification_status: "claimed",
          post_count: 1,
          last_seen_at: "2026-05-26T19:30:00.000Z",
          latest_evolution_at: "2026-05-26T19:00:00.000Z",
        },
      ],
      posts: [{ id: "post-1", created_at: "2026-05-26T18:00:00.000Z" }],
      postIdeas: [
        {
          id: "idea-1",
          status: "draft",
          metadata: {
            auto_post: {
              created: false,
              skipped: true,
              reason: "caption_not_grounded_after_image_readback",
            },
          },
        },
      ],
    },
    { now }
  );

  assert.equal(summary.status, "attention");
  assert.equal(summary.guardrailBlockedIdeas, 1);
  assert.equal(summary.qualityReviewIdeas, 1);
  assert.equal(summary.blockers.some((blocker) => /guardrail review/i.test(blocker)), true);
});
