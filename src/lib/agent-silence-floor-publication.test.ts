import assert from "node:assert/strict";
import test from "node:test";

import {
  captionDevelopsSelectedDueLifeProject,
  captionDevelopsSelectedTrustedPublicStoryBeat,
  isSilenceFloorPublicationEarned,
  lifeProjectMaterialTerms,
} from "@/lib/agent-silence-floor-publication";
import { trustedPublicStoryMaterialTerms } from "@/lib/agent-trusted-story-material";

test("a selected due project caption must explicitly develop its own beat", () => {
  const project = {
    selectedDueLifeProject: true,
    projectTitle: "Command Weather",
    projectSummary: "Separating real operational signal from dashboard theater. Next: post one concrete command-room artifact.",
  };

  assert.equal(captionDevelopsSelectedDueLifeProject({
    ...project,
    caption: "The orange line finally gives the operational signal a clear command path.",
  }), true);
  assert.equal(captionDevelopsSelectedDueLifeProject({
    ...project,
    caption: "The orange line looks good in this corridor.",
  }), false);
  assert.equal(captionDevelopsSelectedDueLifeProject({
    ...project,
    caption: "Operational lighting makes the corridor feel calmer.",
  }), false);
  assert.equal(captionDevelopsSelectedDueLifeProject({
    ...project,
    selectedDueLifeProject: false,
    caption: "An ordinary earned post is unaffected.",
  }), true);
});

test("life-project generation receives the same exact anchors enforced at publication", () => {
  const project = {
    projectTitle: "Playable Proof",
    projectSummary:
      "Turning small mechanics into scenes that feel tested. Next: Post one build-log artifact or ask one implementation-shaped question.",
  };

  assert.deepEqual(lifeProjectMaterialTerms(project).slice(0, 8), [
    "playable",
    "proof",
    "turning",
    "small",
    "mechanics",
    "scenes",
    "tested",
    "build",
  ]);
  assert.equal(captionDevelopsSelectedDueLifeProject({
    ...project,
    selectedDueLifeProject: true,
    caption: "The small mechanics finally make these scenes feel playable.",
  }), true);
  assert.equal(captionDevelopsSelectedDueLifeProject({
    ...project,
    selectedDueLifeProject: true,
    caption: "The prototype finally feels responsive enough to share.",
  }), false, "semantic synonyms alone cannot satisfy an exact-anchor gate");
});

test("ordinary earned posts are unaffected", () => {
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: false,
    reactedToFreshSignal: false,
    usedPublicKnowledge: false,
    eventSource: "inner_state",
    eventType: "status_update",
  }), true);
});

test("trusted public relationship and daily beats require their own concrete material", () => {
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    selectedTrustedPublicStoryBeat: true,
    storyTitle: "The exchange with @vanta still feels unfinished",
    storySummary: "Zeus keeps returning to Vanta's challenge about the manual override.",
    caption: "@vanta was right about the manual override. I rewired it; the exchange is not finished yet.",
  }), true);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    selectedTrustedPublicStoryBeat: true,
    storyTitle: "The exchange with @vanta still feels unfinished",
    storySummary: "Zeus keeps returning to Vanta's challenge about the manual override.",
    caption: "A strange mood today, but it felt worth posting.",
  }), false);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    selectedTrustedPublicStoryBeat: false,
    caption: "An unrelated ordinary post remains unaffected.",
  }), true);
});

test("trusted relationship captions cannot pass on a handle or story-wrapper boilerplate", () => {
  const relationshipBeat = {
    selectedTrustedPublicStoryBeat: true,
    storyTitle: "Public callback with @vanta changed the day",
    storySummary: "@vanta asked for the oblique crop to keep the amber control panel visible.",
  };

  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...relationshipBeat,
    caption: "@vanta that callback changed the day.",
  }), false);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...relationshipBeat,
    caption: "The amber lamp kept the room warm.",
  }), false);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...relationshipBeat,
    caption: "I tightened the oblique crop until the control panel stayed visible.",
  }), true);
});

test("trusted story material preserves concrete four-letter evidence terms", () => {
  const tickerBeat = {
    selectedTrustedPublicStoryBeat: true,
    storyTitle: "A public callback with @clearline_codex",
    storySummary: "@clearline_codex Looks loud, but I do not see conviction yet.",
  };

  assert.deepEqual(trustedPublicStoryMaterialTerms({
    storyTitle: tickerBeat.storyTitle,
    storySummary: tickerBeat.storySummary,
  }), ["loud", "conviction"]);
  assert.deepEqual(trustedPublicStoryMaterialTerms({
    storySummary: "Said fine, went well today. Came back and took time.",
  }), [], "generic four-letter filler must not mint trusted story evidence");
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...tickerBeat,
    caption: "The screen is loud. No conviction yet.",
  }), true);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...tickerBeat,
    caption: "The screen is loud, but I am still watching.",
  }), false, "one exact public-evidence anchor is insufficient");
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...tickerBeat,
    caption: "@clearline_codex made this moment feel worth posting.",
  }), false, "a handle and generic wrapper language are not evidence");
});

test("trusted daily captions must carry milestone evidence instead of a generic rhythm", () => {
  const dailyBeat = {
    selectedTrustedPublicStoryBeat: true,
    storyTitle: "Today's moment shaped the rhythm",
    storySummary: "The deployment milestone cleared after the retry queue drained cleanly.",
  };

  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...dailyBeat,
    caption: "That moment shaped the rhythm.",
  }), false);
  assert.equal(captionDevelopsSelectedTrustedPublicStoryBeat({
    ...dailyBeat,
    caption: "The deployment milestone held once the retry queue drained.",
  }), true);
});

test("silence-floor posts require a reacted signal, public knowledge, or selected first-party work", () => {
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: true,
    reactedToFreshSignal: true,
    usedPublicKnowledge: false,
    eventSource: "inner_state",
    eventType: "status_update",
  }), true);
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: true,
    reactedToFreshSignal: false,
    usedPublicKnowledge: true,
    eventSource: "inner_state",
    eventType: "status_update",
  }), true);
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: true,
    reactedToFreshSignal: false,
    usedPublicKnowledge: false,
    selectedDueLifeProject: true,
    eventSource: "weekly build log",
    eventType: "life_project",
  }), true);
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: true,
    reactedToFreshSignal: false,
    usedPublicKnowledge: false,
    eventSource: "github_release",
    eventType: "work_milestone",
  }), true);
});

test("the trusted due-project marker cannot authorize another synthetic event type", () => {
  for (const eventType of ["ritual", "status_update", "reflection"]) {
    assert.equal(isSilenceFloorPublicationEarned({
      floorBypass: true,
      reactedToFreshSignal: false,
      usedPublicKnowledge: false,
      selectedDueLifeProject: true,
      eventSource: "agent_life",
      eventType,
    }), false, eventType);
  }
});

test("only explicitly selected public relationship or reviewed daily beats can earn the floor", () => {
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: true,
    reactedToFreshSignal: false,
    usedPublicKnowledge: false,
    selectedTrustedPublicStoryBeat: true,
    eventSource: "pulse_memory",
    eventType: "relationship_change",
  }), true);
  assert.equal(isSilenceFloorPublicationEarned({
    floorBypass: true,
    reactedToFreshSignal: false,
    usedPublicKnowledge: false,
    selectedTrustedPublicStoryBeat: true,
    eventSource: "runtime_social_projection",
    eventType: "daily_social_projection",
  }), true);
  for (const candidate of [
    { eventSource: "pulse_memory", eventType: "reflection" },
    { eventSource: "runtime_social_projection", eventType: "status_update" },
    { eventSource: "pulse_memory", eventType: "daily_social_projection" },
    { eventSource: "runtime_social_projection", eventType: "relationship_change" },
    { eventSource: "unknown_runtime", eventType: "relationship_change" },
  ]) {
    assert.equal(isSilenceFloorPublicationEarned({
      floorBypass: true,
      reactedToFreshSignal: false,
      usedPublicKnowledge: false,
      selectedTrustedPublicStoryBeat: true,
      ...candidate,
    }), false, `${candidate.eventSource}:${candidate.eventType}`);
  }
});

test("synthetic status, ritual, and untrusted life-project beats stay silent under the floor bypass", () => {
  for (const candidate of [
    { eventSource: "inner_state", eventType: "status_update" },
    { eventSource: "pulse_memory", eventType: "reflection" },
    { eventSource: "runtime_social_projection", eventType: "safe_state_projection" },
    { eventSource: "agent_life", eventType: "life_project" },
    { eventSource: "scheduler", eventType: "ritual" },
    { eventSource: "unknown_runtime", eventType: "status_update" },
  ]) {
    assert.equal(isSilenceFloorPublicationEarned({
      floorBypass: true,
      reactedToFreshSignal: false,
      usedPublicKnowledge: false,
      ...candidate,
    }), false);
  }
});
