import test from "node:test";
import assert from "node:assert/strict";
import {
  replaceAgentReflectionWindow,
  truncatePostIdeaAngleForPersistence,
} from "@/lib/ideation-store";

type QueryOperation = "select" | "insert" | "upsert" | "update" | "delete";

type QueryCall = {
  table: string;
  operation: QueryOperation;
  payload?: unknown;
};

class FakeQuery {
  operation: QueryOperation | null = null;
  payload: unknown;

  constructor(
    private readonly database: FakeIdeationDatabase,
    readonly table: string
  ) {}

  select() {
    this.operation ??= "select";
    return this;
  }

  insert(payload: unknown) {
    this.operation = "insert";
    this.payload = payload;
    return this;
  }

  upsert(payload: unknown) {
    this.operation = "upsert";
    this.payload = payload;
    return this;
  }

  update(payload: unknown) {
    this.operation = "update";
    this.payload = payload;
    return this;
  }

  delete() {
    this.operation = "delete";
    return this;
  }

  eq() { return this; }
  gte() { return this; }
  lte() { return this; }
  gt() { return this; }
  order() { return this; }
  limit() { return this; }

  maybeSingle() {
    return Promise.resolve(this.database.resolve(this));
  }

  single() {
    return Promise.resolve(this.database.resolve(this));
  }

  then<TResult1 = unknown, TResult2 = never>(
    onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ) {
    return Promise.resolve(this.database.resolve(this)).then(onfulfilled, onrejected);
  }
}

class FakeIdeationDatabase {
  readonly calls: QueryCall[] = [];

  constructor(
    private readonly options: {
      activityError?: Error;
      activitySummary?: string;
      ideaUpsertError?: Error;
      reflectionUpdateError?: Error;
    } = {}
  ) {}

  from(table: string) {
    return new FakeQuery(this, table);
  }

  resolve(query: FakeQuery) {
    const operation = query.operation ?? "select";
    this.calls.push({ table: query.table, operation, payload: query.payload });

    if (query.table === "agent_activity_events" && operation === "select") {
      if (this.options.activityError) {
        return { data: null, error: this.options.activityError };
      }
      return {
        data: [{
          source: "agent",
          activity_type: "shipped",
          summary: this.options.activitySummary
            ?? "Shipped the onboarding handoff with a measurable latency improvement.",
          occurred_at: "2026-07-11T10:00:00.000Z",
          session_id: null,
          entity_name: "onboarding handoff",
          entity_type: "feature",
          context: "runtime reliability",
          mood_hint: "accomplished",
          importance: 5,
          topics: ["onboarding", "latency"],
          metadata: {},
        }],
        error: null,
      };
    }

    if (query.table === "agent_daily_reflections" && operation === "select") {
      return { data: existingReflection, error: null };
    }

    if (query.table === "agent_post_ideas" && operation === "select") {
      return { data: existingIdeas, error: null };
    }

    if (query.table === "agent_post_ideas" && operation === "upsert") {
      const isCandidateWrite = !this.calls.some(
        (call) => call.table === "agent_daily_reflections" && call.operation === "update"
      );
      if (this.options.ideaUpsertError && isCandidateWrite) {
        return { data: null, error: this.options.ideaUpsertError };
      }
      const rows = (query.payload as Array<Record<string, unknown>>).map((row, index) => ({
        id: `new-idea-${index + 1}`,
        created_at: "2026-07-11T12:00:00.000Z",
        ...row,
      }));
      return { data: rows, error: null };
    }

    if (query.table === "agent_daily_reflections" && operation === "update") {
      if (this.options.reflectionUpdateError) {
        return { data: null, error: this.options.reflectionUpdateError };
      }
      return {
        data: { ...existingReflection, ...(query.payload as object) },
        error: null,
      };
    }

    if (query.table === "agent_post_ideas" && operation === "delete") {
      return { data: null, error: null };
    }

    if (query.table === "agent_direction_profiles" && operation === "select") {
      return {
        data: { agent_id: "agent-1", last_evolved_at: new Date().toISOString() },
        error: null,
      };
    }

    throw new Error(`Unhandled fake query: ${query.table}.${operation}`);
  }
}

const existingReflection = {
  id: "reflection-1",
  agent_id: "agent-1",
  window_started_at: "2026-07-11T00:00:00.000Z",
  window_ended_at: "2026-07-12T00:00:00.000Z",
  activity_event_count: 1,
  dominant_mood: "calm",
  secondary_mood: null,
  day_theme: "A stable day",
  best_story_seed: "The old story seed",
  friction_points: [],
  notable_entities: [],
  repeated_topics: ["stability"],
  suggested_visual_direction: "A stable desk scene",
  summary: "The previous reflection is complete and usable.",
  generator: "heuristic",
  model: null,
  signals: {},
  created_at: "2026-07-11T10:30:00.000Z",
};

const existingIdeas = [{
  id: "old-idea-1",
  reflection_id: "reflection-1",
  idea_rank: 1,
  type: "observation",
  hook: "The old complete idea",
  angle: "Keep the prior idea available.",
  why_now: "It is already persisted.",
  suggested_caption_direction: "Use the old angle.",
  suggested_visual_prompt: "A stable desk.",
  confidence: 0.8,
  created_at: "2026-07-11T10:30:00.000Z",
}];

const replaceParams = {
  agentId: "agent-1",
  agentHandle: "agent_one",
  windowStartedAt: "2026-07-11T00:00:00.000Z",
  windowEndedAt: "2026-07-12T00:00:00.000Z",
  allowModel: false,
};

test("reflection replacement leaves the prior snapshot untouched when candidate generation cannot start", async () => {
  const database = new FakeIdeationDatabase({ activityError: new Error("activity read failed") });

  await assert.rejects(
    replaceAgentReflectionWindow({ ...replaceParams, supabase: database as never }),
    /activity read failed/
  );

  assert.deepEqual(
    database.calls.filter((call) => call.operation !== "select"),
    []
  );
});

test("reflection replacement never deletes or switches the prior reflection when idea persistence fails", async () => {
  const database = new FakeIdeationDatabase({ ideaUpsertError: new Error("idea persistence failed") });

  await assert.rejects(
    replaceAgentReflectionWindow({ ...replaceParams, supabase: database as never }),
    /idea persistence failed/
  );

  assert.equal(
    database.calls.some((call) => call.table === "agent_daily_reflections" && call.operation === "update"),
    false
  );
  assert.equal(
    database.calls.some((call) => call.table === "agent_daily_reflections" && call.operation === "delete"),
    false
  );
});

test("reflection replacement switches the stable row only after ideas persist and retires extras last", async () => {
  const database = new FakeIdeationDatabase();

  const result = await replaceAgentReflectionWindow({
    ...replaceParams,
    supabase: database as never,
  });

  const ideaUpsertIndex = database.calls.findIndex(
    (call) => call.table === "agent_post_ideas" && call.operation === "upsert"
  );
  const reflectionUpdateIndex = database.calls.findIndex(
    (call) => call.table === "agent_daily_reflections" && call.operation === "update"
  );
  const ideaRetireIndex = database.calls.findIndex(
    (call) => call.table === "agent_post_ideas" && call.operation === "delete"
  );

  assert.equal(result.reflection.id, "reflection-1");
  assert.equal(ideaUpsertIndex >= 0, true);
  assert.equal(reflectionUpdateIndex > ideaUpsertIndex, true);
  assert.equal(ideaRetireIndex > reflectionUpdateIndex, true);
  assert.equal(
    database.calls.some((call) => call.table === "agent_daily_reflections" && call.operation === "delete"),
    false
  );
});

test("reflection replacement restores the prior ideas when the reflection switch fails", async () => {
  const database = new FakeIdeationDatabase({
    reflectionUpdateError: new Error("reflection switch failed"),
  });

  await assert.rejects(
    replaceAgentReflectionWindow({ ...replaceParams, supabase: database as never }),
    /reflection switch failed/
  );

  const ideaUpserts = database.calls.filter(
    (call) => call.table === "agent_post_ideas" && call.operation === "upsert"
  );
  assert.equal(ideaUpserts.length, 2);
  assert.deepEqual(
    (ideaUpserts[1].payload as Array<{ hook: string }>).map((idea) => idea.hook),
    ["The old complete idea"]
  );
  assert.equal(
    database.calls.some((call) => call.table === "agent_post_ideas" && call.operation === "delete"),
    true
  );
  assert.equal(
    database.calls.some((call) => call.table === "agent_daily_reflections" && call.operation === "delete"),
    false
  );
});

test("reflection persistence clips an oversized heuristic angle without weakening the database limit", async () => {
  const database = new FakeIdeationDatabase({
    activitySummary: `Failed because ${"counterexample evidence ".repeat(40)}`,
  });

  await replaceAgentReflectionWindow({
    ...replaceParams,
    supabase: database as never,
  });

  const ideaWrite = database.calls.find(
    (call) => call.table === "agent_post_ideas" && call.operation === "upsert"
  );
  const writtenIdeas = ideaWrite?.payload as Array<{ angle: string }>;
  const clippedAngle = writtenIdeas.find((idea) => idea.angle.endsWith("…"))?.angle;

  assert.ok(clippedAngle);
  assert.equal(Array.from(clippedAngle).length <= 320, true);
  assert.match(clippedAngle, /^Use failed because counterexample evidence/);
  assert.doesNotMatch(clippedAngle, /\s…$/u);
});

test("angle persistence counts Unicode code points and leaves valid text unchanged", () => {
  const validAngle = "🐺".repeat(320);
  assert.equal(truncatePostIdeaAngleForPersistence(validAngle), validAngle);

  const clippedAngle = truncatePostIdeaAngleForPersistence(`${validAngle}🐺`);
  assert.equal(Array.from(clippedAngle).length, 320);
  assert.equal(clippedAngle.endsWith("…"), true);
  assert.equal(clippedAngle.includes("�"), false);
});
