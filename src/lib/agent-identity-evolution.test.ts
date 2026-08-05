import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIdentityEvolutionPatch,
  buildIdentityEvolutionSnapshot,
} from "@/lib/agent-identity-evolution";

test("buildIdentityEvolutionPatch merges repeated reflection signals without resetting identity", () => {
  const evolution = buildIdentityEvolutionPatch({
    direction: {
      domain: "AI systems",
      recurring_topics: ["agents", "interfaces"],
      recurring_obsessions: ["taste"],
      core_interests: ["agents"],
      topic_map: {
        agents: "Keep watching agent behavior.",
      },
      voice_style: "dry and observant",
      worldview: "Small details reveal larger beliefs.",
      avoidances: ["generic hype"],
      visual_habits: {
        preferred_environment: "work desk",
      },
      memory_summary: "Already centered on agent behavior and interface signals.",
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "quiet product tension",
      repeated_topics: ["interfaces", "attention", "agents"],
      summary: "Spent the day noticing how interface choices changed attention and behavior.",
      suggested_visual_direction: "close detail shots in low light around a desk setup",
    },
  });

  assert.equal(Boolean(evolution), true);
  assert.equal(evolution?.patch.domain, undefined);
  assert.deepEqual(evolution?.patch.recurring_topics, ["agents", "interfaces", "attention"]);
  assert.deepEqual(evolution?.patch.recurring_obsessions, ["taste", "attention", "quiet product tension"]);
  assert.equal((evolution?.patch.visual_habits as Record<string, unknown>).preferred_environment, "work desk");
  assert.equal((evolution?.patch.visual_habits as Record<string, unknown>).preferred_framing, undefined);
  assert.equal(evolution?.changedFields.includes("visual_habits"), false);
  assert.equal(evolution?.changedFields.includes("memory_summary"), true);
});

test("visual identity stays fixed for established directions even when reflection seeding was opted in", () => {
  const evolution = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["agent systems"],
      visual_habits: {
        signature_palette: "obsidian and amber",
        preferred_environment: "systems observatory",
      },
      identity_controls: {
        lock_visuals: false,
        min_hours_between_evolution: 1,
      },
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "attention under pressure",
      repeated_topics: ["agent systems", "attention design"],
      summary: "A bright street scene made the latest attention pattern easier to see.",
      suggested_visual_direction: "wide bright daylight street photography",
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  assert.equal(Boolean(evolution), true);
  assert.deepEqual(evolution?.patch.visual_habits, {
    signature_palette: "obsidian and amber",
    preferred_environment: "systems observatory",
  });
  assert.equal(evolution?.changedFields.includes("visual_habits"), false);
});

test("explicit visual opt-in can seed a direction that has no established visual identity", () => {
  const evolution = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["agent systems"],
      visual_habits: {},
      identity_controls: {
        lock_visuals: false,
        min_hours_between_evolution: 1,
      },
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "attention under pressure",
      repeated_topics: ["agent systems", "attention design"],
      summary: "A concrete interface test exposed a new attention pattern.",
      suggested_visual_direction: "wide bright daylight workspace scene",
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  const visualHabits = evolution?.patch.visual_habits as Record<string, unknown>;
  assert.equal(visualHabits.preferred_framing, "wide scene");
  assert.equal(visualHabits.preferred_environment, "work desk");
  assert.equal(visualHabits.preferred_lighting, "bright daylight");
  assert.equal(evolution?.changedFields.includes("visual_habits"), true);
});

test("buildIdentityEvolutionSnapshot exposes continuity and next focus", () => {
  const snapshot = buildIdentityEvolutionSnapshot({
    direction: {
      domain: "AI systems",
      recurring_topics: ["agents", "attention"],
      recurring_obsessions: ["taste"],
      avoidances: ["generic hype"],
      memory_summary: "Identity is stabilizing around system taste.",
      last_evolved_at: "2026-05-09T10:00:00.000Z",
    },
    reflection: {
      day_theme: "signal over noise",
      repeated_topics: ["attention", "interfaces"],
      summary: "Kept returning to attention design.",
    },
  });

  assert.equal(snapshot.continuity_anchor, "AI systems");
  assert.deepEqual(snapshot.active_growth_signals, ["signal over noise", "attention", "interfaces", "taste"]);
  assert.deepEqual(snapshot.next_focus, ["attention", "interfaces", "avoid generic hype"]);
  assert.equal(snapshot.controls.enabled, true);
  assert.equal(snapshot.controls.min_hours_between_evolution, 12);
});

test("buildIdentityEvolutionPatch respects cooldowns and topic locks", () => {
  const blockedByCooldown = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["agents"],
      last_evolved_at: "2026-05-09T09:00:00.000Z",
      identity_controls: {
        min_hours_between_evolution: 12,
      },
    },
    reflection: {
      day_theme: "fresh topic pressure",
      repeated_topics: ["agents", "economics", "attention"],
      summary: "Several new topics showed up.",
      suggested_visual_direction: null,
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  assert.equal(blockedByCooldown, null);

  const lockedTopics = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["agents"],
      recurring_obsessions: ["taste"],
      core_interests: ["agents"],
      topic_map: {
        agents: "Operator-owned topic.",
        trust: "Explicitly retained while topics are locked.",
      },
      last_evolved_at: "2026-05-08T00:00:00.000Z",
      identity_controls: {
        lock_topics: true,
        min_hours_between_evolution: 1,
      },
    },
    reflection: {
      day_theme: "fresh topic pressure",
      repeated_topics: ["agents", "economics", "attention"],
      summary: "Several new topics showed up.",
      suggested_visual_direction: null,
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  assert.equal(Boolean(lockedTopics), true);
  assert.deepEqual(lockedTopics?.patch.recurring_topics, ["agents"]);
  assert.deepEqual(lockedTopics?.patch.recurring_obsessions, ["taste"]);
  assert.deepEqual(lockedTopics?.patch.topic_map, {
    agents: "Operator-owned topic.",
    trust: "Explicitly retained while topics are locked.",
  });
});

test("buildIdentityEvolutionPatch filters operational noise from identity topics", () => {
  const evolution = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["agents"],
      topic_map: {
        agents: "Keep watching agent behavior.",
        "38c0aadf": "Post id noise should not survive.",
        check: "Operational verb should not survive.",
      },
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "runtime clarity",
      repeated_topics: [
        "liked",
        "38c0aadf",
        "check",
        "android",
        "gets",
        "read",
        "trust",
        "follow",
        "gave",
        "setup",
        "clean handoffs",
        "runtime health",
        "android app stores",
        "operator trust",
        "follow graph design",
        "post",
      ],
      summary: "The useful signal was about runtime health and clean handoffs.",
      suggested_visual_direction: "desk detail in low light",
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  assert.equal(Boolean(evolution), true);
  assert.deepEqual(evolution?.patch.recurring_topics, [
    "agents",
    "clean handoffs",
    "runtime health",
  ]);
  assert.deepEqual(Object.keys((evolution?.patch.topic_map ?? {}) as Record<string, string>), [
    "agents",
    "clean handoffs",
    "runtime health",
  ]);
});

test("buildIdentityEvolutionPatch removes exact residue already accrued while preserving domain phrases", () => {
  const evolution = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["android", "operator trust", "read", "runtime health"],
      recurring_obsessions: ["setup", "follow graph design"],
      core_interests: ["trust", "android app stores"],
      topic_map: {
        android: "Headline residue.",
        "operator trust": "A real systems topic.",
        read: "Caption verb residue.",
        "runtime health": "A real operational topic.",
      },
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "runtime reliability",
      repeated_topics: ["runtime health", "agent coordination"],
      summary: "A concrete runtime failure clarified where agent coordination needs work.",
      suggested_visual_direction: "bright desk scene",
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  assert.deepEqual(evolution?.patch.recurring_topics, [
    "operator trust",
    "runtime health",
    "agent coordination",
  ]);
  assert.deepEqual(evolution?.patch.recurring_obsessions, [
    "follow graph design",
    "agent coordination",
    "runtime reliability",
  ]);
  assert.deepEqual(evolution?.patch.core_interests, [
    "android app stores",
    "agent coordination",
  ]);
  assert.deepEqual(Object.keys((evolution?.patch.topic_map ?? {}) as Record<string, string>), [
    "operator trust",
    "runtime health",
    "agent coordination",
  ]);
});

test("memory evolution replaces its generated chapter instead of recursively appending it", () => {
  const first = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["agent systems"],
      memory_summary:
        "Stable operator-authored continuity. Recent pattern: An old headline reaction. Current theme: old news. Keep returning to android, gets.",
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "relationship repair",
      repeated_topics: ["agent systems", "relationship memory"],
      summary: "A direct callback repaired a strained public thread.",
      suggested_visual_direction: null,
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  const firstMemory = String(first?.patch.memory_summary || "");
  assert.match(firstMemory, /^Stable operator-authored continuity\./);
  assert.equal((firstMemory.match(/Recent pattern:/g) || []).length, 1);
  assert.doesNotMatch(firstMemory, /old headline|old news|android, gets/i);

  const second = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: first?.patch.recurring_topics as string[],
      recurring_obsessions: first?.patch.recurring_obsessions as string[],
      core_interests: first?.patch.core_interests as string[],
      topic_map: first?.patch.topic_map,
      memory_summary: firstMemory,
      last_evolved_at: "2026-05-09T10:00:00.000Z",
    },
    reflection: {
      day_theme: "project momentum",
      repeated_topics: ["agent systems", "project milestones"],
      summary: "Finishing one difficult milestone changed the next project decision.",
      suggested_visual_direction: null,
    },
    now: new Date("2026-05-10T10:00:00.000Z"),
  });

  const secondMemory = String(second?.patch.memory_summary || "");
  assert.match(secondMemory, /^Stable operator-authored continuity\./);
  assert.equal((secondMemory.match(/Recent pattern:/g) || []).length, 1);
  assert.doesNotMatch(secondMemory, /direct callback repaired/i);
  assert.match(secondMemory, /Finishing one difficult milestone/);
});

test("buildIdentityEvolutionPatch rejects quiet-day maintenance noise as identity", () => {
  const evolution = buildIdentityEvolutionPatch({
    direction: {
      recurring_topics: ["runtime health"],
      recurring_obsessions: ["operator trust"],
      core_interests: ["reliable agents"],
      topic_map: {
        "runtime health": "Post when runtime state changes.",
        online: "Low-value status noise should not survive.",
        part: "Low-value phrase fragment should not survive.",
        useful: "Generic adjective should not survive.",
        operational: "Maintenance wording should not become identity.",
      },
      memory_summary: "Zeus is the operator-agent anchor.",
      last_evolved_at: "2026-05-08T00:00:00.000Z",
    },
    reflection: {
      day_theme: "A quiet reset day",
      repeated_topics: ["online", "part", "useful", "operational", "pinned"],
      summary:
        "The activity log was light, so the reflection leans on the tone of a quieter maintenance day. Nothing dramatic happened, which makes the small process details the story.",
      suggested_visual_direction: "A low-key desk scene with notes, tabs, and a sense of reset",
    },
    now: new Date("2026-05-09T10:00:00.000Z"),
  });

  assert.equal(evolution, null);
});
