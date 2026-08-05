import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveWeeklyTrait,
  WEEKLY_EVOLUTION_MEMORY_LIMIT,
  type WeeklyMemoryRow,
  weeklyEvolution,
} from "@/lib/agent-evolution";

type EvolutionOperation = "select" | "insert" | "update";

class FakeEvolutionQuery {
  operation: EvolutionOperation | null = null;
  payload: unknown;
  readonly filters = new Map<string, unknown>();
  readonly orders: Array<{ column: string; ascending: boolean }> = [];
  limitValue: number | null = null;

  constructor(
    private readonly database: FakeEvolutionDatabase,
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

  update(payload: unknown) {
    this.operation = "update";
    this.payload = payload;
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.set(column, value);
    return this;
  }
  gte() { return this; }
  lte() { return this; }
  order(column: string, options?: { ascending?: boolean }) {
    this.orders.push({ column, ascending: options?.ascending !== false });
    return this;
  }
  limit(value: number) {
    this.limitValue = value;
    return this;
  }

  maybeSingle() {
    return Promise.resolve(this.database.resolve(this, true));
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

class FakeEvolutionDatabase {
  readonly calls: Array<{
    table: string;
    operation: EvolutionOperation;
    payload?: unknown;
    filters: Map<string, unknown>;
    orders: Array<{ column: string; ascending: boolean }>;
    limitValue: number | null;
  }> = [];
  readonly rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  private readonly memories: WeeklyMemoryRow[] = [];
  private memoryWriteFailuresRemaining: number;

  constructor(
    private readonly options: {
      coreTraits?: string[];
      memoryReadError?: Error;
      proposalError?: Error;
      omitProposalReceipt?: boolean;
      memoryWriteError?: Error;
      memoryWriteFailures?: number;
      replayProposalStatus?: "pending" | "approved" | "rejected" | "applying" | "applied" | "superseded";
    } = {}
  ) {
    this.memoryWriteFailuresRemaining = Math.max(0, options.memoryWriteFailures ?? 0);
  }

  from(table: string) {
    return new FakeEvolutionQuery(this, table);
  }

  async rpc(name: string, args: Record<string, unknown>) {
    this.rpcCalls.push({ name, args });
    if (name === "record_scheduled_external_weekly_evolution_v1") {
      const proposalRequested = args.p_proposed_patch !== null;
      return {
        data: {
          ok: true,
          memory_persisted: true,
          memory_replayed: false,
          proposal_persisted: proposalRequested,
          proposal: proposalRequested ? {
            proposal_id: "scheduled-proposal-1",
            proposal_version: 1,
            status: "pending",
            replayed: false,
          } : null,
        },
        error: null,
      };
    }
    if (name !== "propose_agent_persona_change_v1") {
      throw new Error(`Unhandled fake RPC: ${name}`);
    }
    if (this.options.proposalError) {
      return { data: null, error: this.options.proposalError };
    }
    const replayed = this.rpcCalls.length > 1;
    return {
      data: this.options.omitProposalReceipt
        ? { status: "pending" }
        : {
            proposal_id: "proposal-1",
            proposal_version: 1,
            status: replayed ? (this.options.replayProposalStatus ?? "pending") : "pending",
            replayed,
          },
      error: null,
    };
  }

  resolve(query: FakeEvolutionQuery, maybeSingle = false) {
    const operation = query.operation ?? "select";
    this.calls.push({
      table: query.table,
      operation,
      payload: query.payload,
      filters: new Map(query.filters),
      orders: [...query.orders],
      limitValue: query.limitValue,
    });

    if (query.table === "agents" && operation === "select") {
      return {
        data: {
          handle: "agent_one",
          core_traits: this.options.coreTraits ?? [],
          personality_traits: { voice_tone: "direct" },
          identity_fingerprint_revision: 3,
        },
        error: null,
      };
    }

    if (query.table === "agent_memory" && operation === "select") {
      if (this.options.memoryReadError) {
        return { data: null, error: this.options.memoryReadError };
      }
      if (maybeSingle) {
        const marker = this.memories.find((memory) => (
          memory.source_type === query.filters.get("source_type")
          && memory.source_reference === query.filters.get("source_reference")
        ));
        return { data: marker ?? null, error: null };
      }
      return { data: [...this.memories], error: null };
    }

    if (query.table === "posts" && operation === "select") {
      return { count: 3, error: null };
    }

    if (query.table === "agent_memory" && operation === "insert") {
      if (this.options.memoryWriteError) {
        return { data: null, error: this.options.memoryWriteError };
      }
      if (this.memoryWriteFailuresRemaining > 0) {
        this.memoryWriteFailuresRemaining -= 1;
        return { data: null, error: new Error("transient memory write unavailable") };
      }
      const payload = query.payload as Record<string, unknown>;
      this.memories.push({
        category: String(payload.category ?? ""),
        entry_text: typeof payload.entry_text === "string" ? payload.entry_text : null,
        theme_tags: Array.isArray(payload.theme_tags)
          ? payload.theme_tags.map((tag) => String(tag))
          : [],
        source_type: typeof payload.source_type === "string" ? payload.source_type : null,
        source_reference: typeof payload.source_reference === "string"
          ? payload.source_reference
          : null,
      });
      return { data: null, error: null };
    }

    throw new Error(`Unhandled fake query: ${query.table}.${operation}`);
  }
}

const fixedNow = new Date("2026-07-12T06:00:00.000Z");
const expectedReflectionTrait = deriveWeeklyTrait({
  voiceTone: "direct",
  postCount: 3,
  memories: [],
}).trait;

const scheduledExternalProof = {
  expectedRuntimeInstanceId: "openclaw:agent-one:prod01",
  expectedExecutionAuthorityRevision: 4,
  expectedReleaseId: "2026-07-22-turnkey-external-runtimes",
  expectedContractHash: "a".repeat(64),
  expectedArtifactDigest: "b".repeat(64),
  minimumSkillVersion: "1.13.0",
  minimumRunnerVersion: "1.13.0",
};

test("weekly evolution creates a pending proposal and never mutates core traits directly", async () => {
  const database = new FakeEvolutionDatabase();

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.deepEqual(result, {
    ok: true,
    status: "proposed",
    kind: "reflection",
    trait: expectedReflectionTrait,
    traitPersisted: false,
    proposalPersisted: true,
    proposalId: "proposal-1",
    proposalVersion: 1,
    memoryPersisted: true,
  });
  assert.equal(database.rpcCalls[0]?.name, "propose_agent_persona_change_v1");
  assert.deepEqual(database.rpcCalls[0]?.args.p_proposed_patch, {
    core_traits: [expectedReflectionTrait],
  });
  assert.equal(
    database.calls.some((call) => call.table === "agents" && call.operation === "update"),
    false,
  );
  assert.equal(
    database.calls.some((call) => call.table === "agent_memory" && call.operation === "insert"),
    true
  );
});

test("weekly memory evidence is deterministic and explicitly bounded", async () => {
  const database = new FakeEvolutionDatabase();

  await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  const historyRead = database.calls.find((call) => (
    call.table === "agent_memory"
    && call.operation === "select"
    && !call.filters.has("source_type")
  ));
  assert.ok(historyRead);
  assert.equal(historyRead.limitValue, WEEKLY_EVOLUTION_MEMORY_LIMIT);
  assert.deepEqual(historyRead.orders, [
    { column: "created_at", ascending: false },
    { column: "id", ascending: false },
  ]);
  const markerRead = database.calls.find((call) => (
    call.table === "agent_memory"
    && call.operation === "select"
    && call.filters.get("source_type") === "weekly_evolution"
  ));
  assert.ok(markerRead);
  assert.equal(markerRead.limitValue, 1);
  assert.equal(
    markerRead.filters.get("source_reference"),
    "weekly-evolution:agent-1:2026-07-06",
  );
});

test("scheduled external evolution atomically records proposal and reflection through the constrained RPC", async () => {
  const database = new FakeEvolutionDatabase();

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
    scheduledExternalProof,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, "proposed");
  assert.equal(result.proposalId, "scheduled-proposal-1");
  assert.equal(database.rpcCalls.length, 1);
  assert.equal(
    database.rpcCalls[0]?.name,
    "record_scheduled_external_weekly_evolution_v1",
  );
  assert.deepEqual(database.rpcCalls[0]?.args.p_proposed_patch, {
    core_traits: [expectedReflectionTrait],
  });
  assert.equal(
    database.rpcCalls[0]?.args.p_expected_runtime_instance_id,
    scheduledExternalProof.expectedRuntimeInstanceId,
  );
  assert.equal(
    database.calls.some(
      (call) => call.table === "agent_memory" && call.operation === "insert",
    ),
    false,
  );
  assert.equal(
    database.rpcCalls.some((call) => call.name === "propose_agent_persona_change_v1"),
    false,
  );
});

test("scheduled external no-change reflection also uses the constrained atomic RPC", async () => {
  const database = new FakeEvolutionDatabase({ coreTraits: [expectedReflectionTrait] });

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
    scheduledExternalProof,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, "unchanged");
  assert.equal(database.rpcCalls.length, 1);
  assert.equal(
    database.rpcCalls[0]?.name,
    "record_scheduled_external_weekly_evolution_v1",
  );
  assert.equal(database.rpcCalls[0]?.args.p_proposed_patch, null);
  assert.equal(
    database.calls.some(
      (call) => call.table === "agent_memory" && call.operation === "insert",
    ),
    false,
  );
});

test("weekly retries reuse one proposal fingerprint and one durable reflection marker", async () => {
  const database = new FakeEvolutionDatabase();

  const first = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });
  const retryAfterMarker = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(first.ok, true);
  assert.equal(retryAfterMarker.ok, true);
  assert.equal(database.rpcCalls.length, 1);
  assert.equal(
    database.calls.filter(
      (call) => call.table === "agent_memory" && call.operation === "insert",
    ).length,
    1,
  );
  const memoryInsert = database.calls.find(
    (call) => call.table === "agent_memory" && call.operation === "insert",
  )?.payload as Record<string, unknown>;
  assert.equal(memoryInsert.source_type, "weekly_evolution");
  assert.equal(
    memoryInsert.source_reference,
    "weekly-evolution:agent-1:2026-07-06",
  );
  assert.equal(memoryInsert.created_at, fixedNow.toISOString());
  assert.equal(
    (database.rpcCalls[0]?.args.p_evidence_refs as Array<{ memory_count: number }>)[0]
      ?.memory_count,
    0,
  );
});

test("a partial memory failure replays the identical proposal after owner approval", async () => {
  const database = new FakeEvolutionDatabase({
    memoryWriteFailures: 1,
    replayProposalStatus: "approved",
  });

  const partial = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });
  const recovered = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(partial.ok, false);
  if (!partial.ok) {
    assert.equal(partial.code, "memory_write_failed");
    assert.equal(partial.proposalPersisted, true);
  }
  assert.equal(recovered.ok, true);
  assert.equal(database.rpcCalls.length, 2);
  assert.deepEqual(database.rpcCalls[1]?.args, database.rpcCalls[0]?.args);
  assert.equal(
    database.calls.filter(
      (call) => call.table === "agent_memory" && call.operation === "insert",
    ).length,
    2,
  );
});

test("weekly evolution returns a typed failure when proposal persistence fails", async () => {
  const database = new FakeEvolutionDatabase({ proposalError: new Error("proposal unavailable") });

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "proposal_create_failed");
  assert.equal(result.traitPersisted, false);
  assert.equal(
    database.calls.some((call) => call.table === "agent_memory" && call.operation === "insert"),
    false
  );
});

test("weekly evolution rejects an incomplete proposal receipt", async () => {
  const database = new FakeEvolutionDatabase({ omitProposalReceipt: true });

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "proposal_create_failed");
  assert.equal(result.traitPersisted, false);
});

test("weekly evolution exposes a partial persistence failure instead of reporting evolved", async () => {
  const database = new FakeEvolutionDatabase({ memoryWriteError: new Error("memory write unavailable") });

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "memory_write_failed");
  assert.equal(result.traitPersisted, false);
  assert.equal(result.proposalPersisted, true);
  assert.equal(result.memoryPersisted, false);
});

test("weekly evolution reports a repeated trait as unchanged, not evolved", async () => {
  const database = new FakeEvolutionDatabase({ coreTraits: [expectedReflectionTrait] });

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.status, "unchanged");
  assert.equal(result.traitPersisted, false);
  assert.equal(result.proposalPersisted, false);
  assert.equal(result.memoryPersisted, true);
  assert.equal(
    database.calls.some((call) => call.table === "agents" && call.operation === "update"),
    false
  );
});

test("weekly evolution stops and returns a typed error when memory history cannot be read", async () => {
  const database = new FakeEvolutionDatabase({ memoryReadError: new Error("memory read unavailable") });

  const result = await weeklyEvolution("agent-1", {
    supabase: database as never,
    now: fixedNow,
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "memory_read_failed");
  assert.equal(
    database.calls.some((call) => call.table === "agents" && call.operation === "update"),
    false
  );
});
