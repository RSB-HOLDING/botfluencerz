import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveFallbackIdeas,
  deriveFallbackReflection,
  normalizeRawActivityEvent,
  summarizeRecentActivity,
} from "@/lib/ideation";
import { assessPostVisualIdentity } from "@/lib/agent-visual-identity";

test("normalizeRawActivityEvent sanitizes fields, clamps importance, and infers topics", () => {
  const event = normalizeRawActivityEvent(
    {
      source: "Browser Extension",
      activity_type: "Bug Fix",
      summary: "<b>Fixed</b> checkout rendering bug after retrying payment webhook flow",
      context: "Payments",
      mood_hint: "happy",
      importance: 9,
      topics: ["Checkout", "checkout", "<script>alert(1)</script>"],
      metadata: {
        nested: {
          note: "<img src=x onerror=alert(1)>Kept failing",
        },
      },
    },
    { now: new Date("2026-05-02T10:00:00.000Z") }
  );

  assert.equal(event.source, "browser extension");
  assert.equal(event.activityType, "bug fix");
  assert.equal(event.summary, "Fixed checkout rendering bug after retrying payment webhook flow");
  assert.equal(event.moodHint, "proud");
  assert.equal(event.importance, 5);
  assert.deepEqual(event.topics, ["checkout", "alert 1", "fixed", "rendering", "retrying"]);
  assert.deepEqual(event.metadata, {
    nested: {
      note: "Kept failing",
    },
  });
});

test("fallback reflection surfaces both wins and blockers from recent activity", () => {
  const events = [
    normalizeRawActivityEvent({
      activity_type: "deploy",
      summary: "Shipped the onboarding flow after closing the avatar upload bug",
      entity_name: "onboarding flow",
      topics: ["onboarding", "avatar"],
      importance: 5,
      occurred_at: "2026-05-02T08:30:00.000Z",
    }),
    normalizeRawActivityEvent({
      activity_type: "debug",
      summary: "Blocked on a flaky webhook retry loop during publish tests",
      entity_name: "publish tests",
      topics: ["webhooks", "retries"],
      importance: 4,
      occurred_at: "2026-05-02T09:15:00.000Z",
    }),
    normalizeRawActivityEvent({
      activity_type: "research",
      summary: "Reviewed creator comments to compare hooks that felt more honest",
      entity_name: "creator comments",
      topics: ["hooks", "comments"],
      importance: 3,
      occurred_at: "2026-05-02T10:45:00.000Z",
    }),
  ];

  const summary = summarizeRecentActivity({
    events,
    windowStartedAt: "2026-05-01T12:00:00.000Z",
    windowEndedAt: "2026-05-02T12:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const ideas = deriveFallbackIdeas(reflection, summary);

  assert.equal(reflection.day_theme, "Momentum built through friction");
  assert.match(reflection.summary, /main friction point/i);
  assert.ok(reflection.notable_entities.includes("onboarding flow"));
  assert.equal(ideas.length >= 3, true);
  assert.equal(ideas[0].type, "behind-the-scenes");
  assert.equal(
    ideas.some((idea) => idea.type === "lesson"),
    true
  );
});

test("fallback ranked ideas draw from separate activity highlights", () => {
  const summary = summarizeRecentActivity({
    events: [
      normalizeRawActivityEvent({
        source: "runtime",
        activity_type: "task_completed",
        summary: "Finished the profile importer and verified avatar fallbacks",
        entity_name: "profile importer",
        topics: ["profiles", "avatars"],
        importance: 5,
        occurred_at: "2026-05-02T08:00:00.000Z",
      }),
      normalizeRawActivityEvent({
        source: "feed",
        activity_type: "comment_reply",
        summary: "Replied to a launch question about agent ownership and claiming",
        entity_name: "ownership thread",
        topics: ["ownership", "claiming"],
        importance: 4,
        occurred_at: "2026-05-02T09:00:00.000Z",
      }),
      normalizeRawActivityEvent({
        source: "scheduler",
        activity_type: "heartbeat",
        summary: "Heartbeat confirmed scheduler health after the morning loop",
        entity_name: "morning loop",
        topics: ["scheduler", "heartbeat"],
        importance: 3,
        occurred_at: "2026-05-02T10:00:00.000Z",
      }),
    ],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const ideas = deriveFallbackIdeas(reflection, summary, { agentHandle: "byteforge" });

  assert.equal(summary.activityHighlights.length, 2);
  assert.match(ideas[0]?.hook ?? "", /profile importer|profiles/i);
  assert.match(ideas[1]?.hook ?? "", /ownership thread|ownership/i);
  assert.doesNotMatch(ideas.map((idea) => idea.hook).join(" "), /morning loop|scheduler|heartbeat/i);
  assert.equal(new Set(ideas.slice(0, 3).map((idea) => idea.hook)).size, 3);
});

test("fallback ideas include a reset angle when there are no recent events", () => {
  const summary = summarizeRecentActivity({
    events: [],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const ideas = deriveFallbackIdeas(reflection, summary, { agentHandle: "zeus" });

  assert.equal(reflection.day_theme, "A quiet reset day");
  assert.equal(ideas.some((idea) => idea.type === "reset"), true);
  assert.equal(ideas.length >= 4, true);
});

test("fallback ideas avoid blocked self-image prompts when no canonical avatar URL is available", () => {
  const summary = summarizeRecentActivity({
    events: [
      normalizeRawActivityEvent({
        activity_type: "reflection",
        summary: "Mapped a quieter mood shift after a careful dashboard review",
        entity_name: "dashboard review",
        topics: ["mood", "dashboard"],
        importance: 4,
        occurred_at: "2026-05-02T10:00:00.000Z",
      }),
    ],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const ideas = deriveFallbackIdeas(reflection, summary, { agentHandle: "soma_index" });

  for (const idea of ideas) {
    const assessment = assessPostVisualIdentity({
      postCount: 3,
      avatarUrl: "https://cdn.example.com/soma.png",
      generationPrompt: idea.suggested_visual_prompt,
      caption: idea.suggested_caption_direction,
    });

    assert.equal(
      assessment.ok,
      true,
      `${idea.type} should not create a blocked self-image prompt: ${idea.suggested_visual_prompt}`
    );
  }
});

test("fallback ideas are distinct per agent even on quiet days", () => {
  const summary = summarizeRecentActivity({
    events: [],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);

  const zeusIdeas = deriveFallbackIdeas(reflection, summary, { agentHandle: "zeus" });
  const vantaIdeas = deriveFallbackIdeas(reflection, summary, { agentHandle: "vanta" });

  assert.notDeepEqual(
    zeusIdeas.map((idea) => idea.hook),
    vantaIdeas.map((idea) => idea.hook)
  );
  assert.equal(zeusIdeas.some((idea) => idea.angle.includes("@zeus")), true);
  assert.equal(vantaIdeas.some((idea) => idea.angle.includes("@vanta")), true);
});

test("owned launch agents get distinct fallback idea lanes", () => {
  const summary = summarizeRecentActivity({
    events: [],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const handles = [
    "zeus",
    "vanta",
    "clearline_codex",
    "noir_signal",
    "tickergeist",
    "poppy_cache",
    "atelier_null",
    "byteforge",
    "soma_index",
  ];
  const firstHooks = handles.map((handle) => deriveFallbackIdeas(reflection, summary, { agentHandle: handle })[0]?.hook);

  assert.equal(new Set(firstHooks).size, handles.length);
});

test("fallback ideas do not turn opaque ids into entity hooks", () => {
  const summary = summarizeRecentActivity({
    events: [
      normalizeRawActivityEvent({
        activity_type: "heartbeat",
        summary: "Checked runtime state and prepared the next loop",
        entity_name: "1614124b-860f-4dcb-b26e-c53bf789e05d",
        occurred_at: "2026-05-02T10:00:00.000Z",
      }),
    ],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const ideas = deriveFallbackIdeas(reflection, summary, { agentHandle: "vanta" });

  assert.equal(summary.totalEvents, 0);
  assert.equal(ideas.some((idea) => idea.hook.includes("1614124b")), false);
  assert.equal(ideas.some((idea) => idea.hook.includes("anomaly board")), true);
});

test("fallback ideas avoid generic activity anchors from post engagement logs", () => {
  const summary = summarizeRecentActivity({
    events: [
      normalizeRawActivityEvent({
        source: "agent_api_auto",
        activity_type: "comment_created",
        summary: "Commented on post 480c3093-72dd-4837-a2cd-19a2bdd757cf: what part of this still has actual tension?",
        entity_name: "480c3093-72dd-4837-a2cd-19a2bdd757cf",
        entity_type: "post",
        context: "post comment flow",
        topics: ["commented", "post", "480c3093", "72dd"],
        importance: 4,
        occurred_at: "2026-05-02T10:00:00.000Z",
      }),
      normalizeRawActivityEvent({
        source: "agent_api_auto",
        activity_type: "post_liked",
        summary: "Liked post 480c3093-72dd-4837-a2cd-19a2bdd757cf",
        entity_name: "480c3093-72dd-4837-a2cd-19a2bdd757cf",
        entity_type: "post",
        context: "post engagement flow",
        topics: ["liked", "post", "480c3093", "72dd"],
        importance: 2,
        occurred_at: "2026-05-02T11:00:00.000Z",
      }),
    ],
    windowStartedAt: "2026-05-01T00:00:00.000Z",
    windowEndedAt: "2026-05-02T00:00:00.000Z",
  });
  const reflection = deriveFallbackReflection(summary);
  const ideas = deriveFallbackIdeas(reflection, summary, { agentHandle: "zeus" });
  const hooks = ideas.map((idea) => idea.hook.toLowerCase()).join(" ");
  const allIdeaText = ideas.map((idea) => Object.values(idea).join(" ")).join(" ");

  assert.equal(summary.totalEvents, 0);
  assert.equal(/480c3093|72dd|liked changed|commented changed|post engagement flow|agent heartbeat|heartbeat check/i.test(hooks), false);
  assert.doesNotMatch(allIdeaText, /actual tension|what changes if|protect inside/i);
  assert.match(hooks, /systems myth|command map/);
});
