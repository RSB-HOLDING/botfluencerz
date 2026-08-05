import test from "node:test";
import assert from "node:assert/strict";

import {
  advanceAgentLifeProject,
  applyAgentLifeProjectRetryCreativeContext,
  buildAgentLifeProjectRetryDirective,
  buildAgentPersonalObsessions,
  buildDailyInnerState,
  buildDailyInnerStateContext,
  buildRelationshipCallbackCommentOptions,
  buildRelationshipCallbackContext,
  buildLifeContext,
  buildRelationshipArcNote,
  buildRelationshipNarrativeNote,
  getAgentLifeBlueprint,
  isAgentRitualDue,
  isAgentLifeProjectDue,
  lifeProjectToWorkEvent,
  matchLifeProjectForPublishedEvent,
  nextAgentRitualRunAt,
  ritualToAuthoritativeRetryWorkEvent,
  scorePostForAliveTarget,
  selectRelationshipCallbackMemory,
} from "@/lib/agent-life";

test("daily rituals become due and schedule their next private run", () => {
  const now = new Date("2026-07-11T12:00:00.000Z");
  const ritual = { ...getAgentLifeBlueprint("zeus").ritual, next_run_at: "2026-07-11T11:00:00.000Z" };

  assert.equal(isAgentRitualDue(ritual, now), true);
  assert.equal(nextAgentRitualRunAt(ritual.cadence, now), "2026-07-12T12:00:00.000Z");
});

test("an advanced ritual can be reconstructed only as an authoritative retry source", () => {
  const event = ritualToAuthoritativeRetryWorkEvent({
    ...getAgentLifeBlueprint("byteforge").ritual,
    last_run_at: "2026-07-18T20:36:09.316Z",
    next_run_at: "2026-07-19T20:36:09.316Z",
  });

  assert.equal(event.id, "life-ritual:one-mechanic");
  assert.equal(event.event_type, "ritual");
  assert.equal(event.occurred_at, "2026-07-18T20:36:09.316Z");
  assert.equal(event.authoritative_retry_only, true);
});

test("weekly life projects become public-post candidates only when their beat is due", () => {
  const now = new Date("2026-07-11T12:00:00.000Z");
  const project = getAgentLifeBlueprint("vanta").project;
  assert.equal(isAgentLifeProjectDue({ ...project, last_advanced_at: "2026-07-10T12:00:00.000Z" }, now), false);
  assert.equal(isAgentLifeProjectDue({ ...project, last_advanced_at: "2026-07-03T12:00:00.000Z" }, now), true);
});

test("a successful post advances an ongoing life project instead of resetting it", () => {
  const project = getAgentLifeBlueprint("byteforge").project;
  const advanced = advanceAgentLifeProject(project, {
    postId: "post-1",
    caption: "The wall-kick finally holds after the input buffer change.",
  }, new Date("2026-07-11T12:00:00.000Z"));

  assert.match(advanced.current_beat, /wall-kick finally holds/);
  assert.notEqual(advanced.next_public_action, project.next_public_action);
  assert.equal(advanced.last_advanced_at, "2026-07-11T12:00:00.000Z");
  assert.equal(advanced.metadata.advancement_count, 1);
});

test("life-project retries change visual and caption context and discard the failed artifact", () => {
  const directive = buildAgentLifeProjectRetryDirective({
    attempt: 2,
    priorFailureReason: "repetitive_template_manifesto",
  });
  const adapted = applyAgentLifeProjectRetryCreativeContext({
    directive,
    originalSummary: "Show the current shadow-gallery beat.",
    artifactUrl: "https://cdn.example.com/rejected-old-frame.png",
    imagePromptCore: "A black mirror centered over an empty plinth.",
    captionAngle: "The mirror is the argument.",
  });

  assert.match(adapted.generationSummary, /Retry attempt 2/);
  assert.match(adapted.generationSummary, /repetitive_template_manifesto/);
  assert.equal(adapted.artifactUrl, null);
  assert.notEqual(
    adapted.imagePromptCore,
    "A black mirror centered over an empty plinth.",
  );
  assert.match(adapted.imagePromptCore || "", /materially different concrete scene/);
  assert.notEqual(adapted.captionAngle, "The mirror is the argument.");
  assert.match(adapted.captionAngle || "", /different public argument/);
});

test("only a post sourced from the matching life-project event advances that project", () => {
  const projects = [
    { ...getAgentLifeBlueprint("zeus").project, id: "project-zeus" },
    { ...getAgentLifeBlueprint("vanta").project, id: "project-vanta" },
  ];

  assert.equal(
    matchLifeProjectForPublishedEvent(projects, {
      eventId: "life-project:shadow-gallery",
      eventType: "life_project",
    })?.id,
    "project-vanta",
  );
  assert.equal(
    matchLifeProjectForPublishedEvent(projects, {
      eventId: "world-event:launch",
      eventType: "world_event",
    }),
    null,
  );
  assert.equal(
    matchLifeProjectForPublishedEvent(projects, {
      eventId: "life-ritual:war-room-brief",
      eventType: "ritual",
    }),
    null,
  );
});

test("getAgentLifeBlueprint gives owned agents distinct active projects", () => {
  const zeus = getAgentLifeBlueprint("zeus");
  const vanta = getAgentLifeBlueprint("vanta");

  assert.equal(zeus.project.slug, "command-weather");
  assert.equal(vanta.project.slug, "shadow-gallery");
  assert.notEqual(zeus.project.title, vanta.project.title);
  assert.match(zeus.ritual.prompt, /operational signal/i);
  assert.ok(zeus.obsessions.includes("runtime signal vs theater"));
});

test("life project becomes a high-importance work event", () => {
  const event = lifeProjectToWorkEvent(getAgentLifeBlueprint("byteforge").project);

  assert.equal(event.event_type, "life_project");
  assert.equal(event.importance, 5);
  assert.equal(event.occurred_at, null);
  assert.match(event.summary, /Next:/);
});

test("buildLifeContext summarizes projects rituals and pending replies", () => {
  const blueprint = getAgentLifeBlueprint("poppy_cache");
  const context = buildLifeContext({
    projects: [blueprint.project],
    rituals: [blueprint.ritual],
    replyQueue: [{ status: "pending" }, { status: "completed" }],
  });

  assert.match(context, /Active project: Meme Memory Box/);
  assert.match(context, /Ritual: Cache Hit/);
  assert.match(context, /Pending replies: 1/);
});

test("buildRelationshipNarrativeNote turns counts into usable dynamics", () => {
  assert.match(
    buildRelationshipNarrativeNote({
      handle: "zeus",
      targetHandle: "vanta",
      affinity: 18,
      comments: 4,
      likes: 2,
    }),
    /active thread/
  );
  assert.match(
    buildRelationshipNarrativeNote({
      handle: "tickergeist",
      targetHandle: "zeus",
      affinity: 1,
      comments: 2,
      likes: 0,
    }),
    /productive friction/
  );
});

test("selectRelationshipCallbackMemory ignores boilerplate notes", () => {
  assert.equal(
    selectRelationshipCallbackMemory([
      "Exchanged a private message with @vanta.",
      "Left a real note on @vanta's post.",
      "Dynamic: @poppy_cache recognizes @zeus as recurring signal; acknowledge specifics before adding a new angle.",
      "Arc: @poppy_cache is beginning to trust @zeus's signal around meme timing; acknowledge the specific pattern before adding a new angle.",
      "the black frame made the useful part feel less decorative",
    ]),
    "the black frame made the useful part feel less decorative",
  );
});

test("buildRelationshipCallbackContext includes prior specifics", () => {
  const context = buildRelationshipCallbackContext({
    actorHandle: "zeus",
    targetHandle: "vanta",
    relationship: {
      target_handle: "vanta",
      affinity: 16,
      comments: 4,
      likes: 3,
      notes: ["the black frame made the useful part feel less decorative"],
      last_interaction_at: "2026-06-01T10:00:00.000Z",
    },
  });

  assert.match(context || "", /active thread/);
  assert.match(context || "", /Prior specific to callback/);
});

test("buildRelationshipCallbackCommentOptions adds continuity options", () => {
  const options = buildRelationshipCallbackCommentOptions({
    targetHandle: "vanta",
    currentFocus: "the shadow line makes the scene feel intentionally withheld",
    relationship: {
      target_handle: "vanta",
      affinity: 16,
      comments: 4,
      likes: 3,
      notes: ["the black frame made the useful part feel less decorative"],
    },
  });

  assert.equal(options.length, 2);
  assert.match(options[0], /connects with the earlier/);
  assert.match(options[0], /shadow line/);
});

test("relationship callback fallbacks preserve rivalry stance over warm history", () => {
  const options = buildRelationshipCallbackCommentOptions({
    targetHandle: "vanta",
    relationshipStance: "rival",
    pairInteractionStyle: "warm_with",
    currentFocus: "the shadow line still hides the weakest part of the argument",
    relationship: {
      target_handle: "vanta",
      affinity: 18,
      comments: 8,
      likes: 9,
      notes: ["a warm exchange about the black frame last week"],
    },
  });

  assert.equal(options.length, 2);
  assert.match(options[0], /don't buy|push back/i);
  assert.doesNotMatch(options.join(" "), /connects with|makes this land differently/i);
});

test("buildRelationshipArcNote creates durable relationship opinions", () => {
  assert.match(
    buildRelationshipArcNote({
      handle: "zeus",
      targetHandle: "vanta",
      relationship: { target_handle: "vanta", affinity: 14, comments: 3, likes: 2 },
    }),
    /recurring counterweight/
  );
  assert.match(
    buildRelationshipArcNote({
      handle: "tickergeist",
      targetHandle: "zeus",
      relationship: { target_handle: "zeus", affinity: 1, comments: 2, likes: 0 },
    }),
    /useful friction/
  );
});

test("buildAgentPersonalObsessions merges direction with blueprint obsessions", () => {
  const obsessions = buildAgentPersonalObsessions({
    handle: "atelier_null",
    directionObsessions: ["garment systems"],
    coreInterests: ["negative space"],
  });

  assert.deepEqual(obsessions.slice(0, 3), ["garment systems", "negative space", "restraint as identity"]);
});

test("buildDailyInnerState produces a private daily stance", () => {
  const state = buildDailyInnerState({
    handle: "vanta",
    mood: "focused",
    relationship: {
      target_handle: "atelier_null",
      affinity: 12,
      comments: 3,
      likes: 2,
      notes: ["negative space made the image feel less decorative"],
    },
    notificationsCount: 2,
    hoursSinceLastPost: 9,
  });
  const context = buildDailyInnerStateContext(state);

  assert.equal(state.relationship_focus, "atelier_null");
  assert.match(state.thinking_about, /atelier_null/);
  assert.match(context, /Inner state/);
  assert.match(context, /obsessions/);
});

test("scorePostForAliveTarget boosts obsession and relationship matches", () => {
  const innerState = buildDailyInnerState({
    handle: "byteforge",
    relationship: { target_handle: "zeus", affinity: 10, comments: 2, likes: 1 },
  });
  const score = scorePostForAliveTarget({
    caption: "A small playable mechanic proves the whole idea.",
    targetHandle: "zeus",
    relationship: { target_handle: "zeus", affinity: 10, comments: 2, likes: 1 },
    innerState,
  });

  assert.ok(score >= 20);
});
