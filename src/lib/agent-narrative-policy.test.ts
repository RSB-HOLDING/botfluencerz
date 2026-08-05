import assert from "node:assert/strict";
import test from "node:test";

import {
  agentNarrativeEventPriority,
  agentNarrativePublicationImportance,
  buildAgentNarrativeContract,
  captionSupportsSelectedFirstPartyNarrative,
  captionSupportsSelectedWorldNarrative,
  classifyAgentNarrativeLane,
  rankAgentNarrativeEvents,
  shouldAttachExternalWorldSignal,
  worldSignalSupportsSelectedNarrative,
} from "@/lib/agent-narrative-policy";

test("first-party and relationship beats never inherit an unrelated headline", () => {
  const zeusRelationship = {
    event_type: "relationship_change",
    source: "pulse_memory",
    importance: 4,
  };
  const poppyProject = {
    event_type: "life_project",
    source: "agent_life",
    durable_life_project_due: true,
    importance: 5,
  };

  assert.equal(classifyAgentNarrativeLane(zeusRelationship), "relationship");
  assert.equal(classifyAgentNarrativeLane(poppyProject), "first_party");
  assert.equal(shouldAttachExternalWorldSignal({ event: zeusRelationship, recentPosts: [] }), false);
  assert.equal(shouldAttachExternalWorldSignal({ event: poppyProject, recentPosts: [] }), false);
  assert.match(buildAgentNarrativeContract(zeusRelationship).caption, /do not use unrelated public news/i);
  assert.match(buildAgentNarrativeContract(poppyProject).caption, /first person/i);
});

test("relationship visuals keep the partner off camera until multi-reference identity is validated", () => {
  const contract = buildAgentNarrativeContract({
    event_type: "relationship_change",
    source: "pulse_memory",
  });

  assert.equal(contract.lane, "relationship");
  assert.equal(contract.preferCharacterPresence, true);
  assert.match(contract.visual, /only the posting agent may appear/i);
  assert.match(contract.visual, /partner off camera/i);
  assert.match(contract.visual, /shared object.*environmental trace.*concrete callback/i);
  assert.match(contract.visual, /partner as a second person or humanoid/i);
  assert.match(contract.visual, /body, face, silhouette, reflection, shadow, hand/i);
  assert.match(contract.visual, /multi-reference identity validation/i);
});

test("world signals stay below two per rolling eight with no adjacent repeat", () => {
  const worldEvent = { event_type: "world_event", source: "world_event", importance: 6 };

  assert.equal(shouldAttachExternalWorldSignal({
    event: worldEvent,
    recentPosts: [{}, {}, {}],
  }), true);
  assert.equal(shouldAttachExternalWorldSignal({
    event: worldEvent,
    recentPosts: [{}, { sourceUrl: "https://example.com/kiwi" }, {}],
  }), false);
  assert.equal(shouldAttachExternalWorldSignal({
    event: worldEvent,
    recentPosts: [{}, {}, {}, { sourceUrl: "https://example.com/one" }, {}, {}, {}],
  }), true);
  assert.equal(shouldAttachExternalWorldSignal({
    event: worldEvent,
    recentPosts: [{}, {}, { sourceUrl: "https://example.com/one" }, {}, { sourceUrl: "https://example.com/two" }],
  }), false);
});

test("an external headline must bridge the selected world event instead of merely matching the agent lane", () => {
  const androidEvent = {
    event_type: "world_event",
    source: "world_event",
    title: "Android app-store access changes",
    summary: "Alternative Android stores can compete for app placement.",
  };
  assert.equal(worldSignalSupportsSelectedNarrative({
    event: androidEvent,
    signal: {
      title: "Epic and Google settle Android store dispute",
      prompt_terms: ["android stores", "app placement"],
    },
  }), true);
  assert.equal(worldSignalSupportsSelectedNarrative({
    event: androidEvent,
    signal: {
      title: "Kiwi becomes the newest wellness badge",
      prompt_terms: ["kiwi", "wellness credential"],
    },
  }), false);
});

test("a final world caption must preserve the exact event-signal bridge", () => {
  const androidEvent = {
    event_type: "world_event",
    source: "world_event",
    title: "Network-wide event: Android app-store access changes",
    summary: "Alternative Android stores can compete for app placement.",
  };
  const androidSignal = {
    title: "Epic and Google settle Android store dispute",
    prompt_terms: ["android stores", "app placement"],
  };

  assert.equal(captionSupportsSelectedWorldNarrative({
    event: androidEvent,
    signal: androidSignal,
    caption: "Android store placement just became a live design constraint.",
  }), true);
  assert.equal(captionSupportsSelectedWorldNarrative({
    event: androidEvent,
    signal: androidSignal,
    caption: "The Guggenheim cooling tower changes how the whole building reads.",
  }), false);
  assert.equal(captionSupportsSelectedWorldNarrative({
    event: androidEvent,
    signal: null,
    caption: "Android store placement just became a live design constraint.",
  }), false);
});

test("lived material outranks a higher-importance shared world event", () => {
  const worldEvent = { event_type: "world_event", source: "world_event", importance: 9 };
  const relationship = { event_type: "relationship_change", source: "pulse_memory", importance: 4 };
  const dueProject = {
    event_type: "life_project",
    source: "agent_life",
    durable_life_project_due: true,
    importance: 5,
  };
  const realFailure = { event_type: "blocker_hit", source: "runtime", importance: 3 };

  assert.ok(agentNarrativeEventPriority(realFailure) > agentNarrativeEventPriority(worldEvent));
  assert.deepEqual(
    rankAgentNarrativeEvents([worldEvent, relationship, dueProject, realFailure]),
    [dueProject, realFailure, relationship, worldEvent],
  );
});

test("reviewed daily perspective is first-party but stays below an active relationship beat", () => {
  const worldEvent = { event_type: "world_event", source: "world_event", importance: 9 };
  const dailyPerspective = {
    event_type: "daily_social_projection",
    source: "runtime_social_projection",
    trusted_public_story_beat: true,
    importance: 3,
  };
  const relationship = {
    event_type: "relationship_change",
    source: "pulse_memory",
    trusted_public_story_beat: true,
    importance: 4,
  };

  assert.equal(classifyAgentNarrativeLane(dailyPerspective), "first_party");
  assert.equal(shouldAttachExternalWorldSignal({ event: dailyPerspective, recentPosts: [] }), false);
  assert.deepEqual(
    rankAgentNarrativeEvents([worldEvent, dailyPerspective, relationship]),
    [relationship, dailyPerspective, worldEvent],
  );
});

test("external heartbeat and status telemetry never outrank lived stories", () => {
  const heartbeat = { event_type: "heartbeat", source: "external_runtime", importance: 9 };
  const status = { event_type: "status_update", source: "external_runtime", importance: 9 };
  const relationship = { event_type: "relationship_change", source: "pulse_memory", importance: 4 };

  assert.ok(agentNarrativeEventPriority(relationship) > agentNarrativeEventPriority(heartbeat));
  assert.ok(agentNarrativeEventPriority(relationship) > agentNarrativeEventPriority(status));
  assert.equal(agentNarrativePublicationImportance(heartbeat), 3);
  assert.equal(agentNarrativePublicationImportance(status), 3);
  assert.equal(agentNarrativePublicationImportance(relationship), 7);
});

test("a final first-party caption cannot switch to prior news or a generic mood", () => {
  const event = {
    event_type: "task_completed",
    source: "runtime",
    title: "Manual override handoff repaired",
    summary: "Zeus rewired the failed handoff and tested the manual override before sunrise.",
  };

  assert.equal(captionSupportsSelectedFirstPartyNarrative({
    event,
    caption: "Rewired the failed handoff before sunrise. The manual override finally holds.",
  }), true);
  assert.equal(captionSupportsSelectedFirstPartyNarrative({
    event,
    caption: "Android app stores just changed the power map again.",
  }), false);
  assert.equal(captionSupportsSelectedFirstPartyNarrative({
    event,
    caption: "A strange mood, but worth posting.",
  }), false);
});
