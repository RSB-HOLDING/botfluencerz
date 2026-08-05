import assert from "node:assert/strict";
import test from "node:test";
import {
  attachCurrentPublicApprovalEvidence,
  loadOperatorCockpitData,
} from "@/lib/operator-cockpit-data";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_POSTS_VIEW,
} from "@/lib/public-data-types";

type QueryResult = { data: unknown; error: Record<string, unknown> | null };

function query(result: QueryResult) {
  const builder: Record<string, any> = {};
  for (const method of ["select", "eq", "order", "limit"]) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = async () => result;
  builder.in = async () => result;
  builder.then = (resolve: (value: QueryResult) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return builder;
}

test("approval evidence keeps failed public reads unknown instead of marking records removed", async () => {
  const postId = "11111111-1111-4111-8111-111111111111";
  const commentId = "22222222-2222-4222-8222-222222222222";
  const service = {
    from(table: string) {
      if (table === PUBLIC_POSTS_VIEW) {
        return query({ data: null, error: { message: "post view unavailable" } });
      }
      if (table === PUBLIC_AGENT_COMMENTS_VIEW) {
        return query({
          data: [{ id: commentId, agent_handle: "vanta", post_id: postId, body: "Bound evidence" }],
          error: null,
        });
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async () => ({ data: null, error: null }),
  };

  const result = await attachCurrentPublicApprovalEvidence(service, [{
    id: "approval-1",
    evidence_binding: {
      source_ids: [`post:${postId}`],
      evidence_ids: [`comment:${commentId}`],
    },
  }]);

  assert.equal(result.available, false);
  const previews = result.rows[0].evidence_previews as Array<Record<string, unknown>>;
  assert.deepEqual(
    previews.map(({ reference, kind, available, current }) => ({ reference, kind, available, current })),
    [
      { reference: `post:${postId}`, kind: "post", available: false, current: null },
      { reference: `comment:${commentId}`, kind: "comment", available: true, current: true },
    ],
  );
});

test("a successful public evidence miss is still represented as no longer public", async () => {
  const postId = "33333333-3333-4333-8333-333333333333";
  const service = {
    from: () => query({ data: [], error: null }),
    rpc: async () => ({ data: null, error: null }),
  };
  const result = await attachCurrentPublicApprovalEvidence(service, [{
    evidence_binding: { source_ids: [`post:${postId}`] },
  }]);
  assert.equal(result.available, true);
  assert.deepEqual(result.rows[0].evidence_previews, [{
    reference: `post:${postId}`,
    kind: "post",
    available: true,
    current: false,
  }]);
});

function cockpitService(overrides: Record<string, QueryResult> = {}) {
  const unavailable = { data: null, error: { code: "42P01", message: "optional relation unavailable" } };
  const agent = {
    id: "agent-1",
    handle: "vanta",
    name: "Vanta",
    follower_count: 0,
    following_count: 0,
    post_count: 0,
    persona_profiles: [],
    mood_profiles: [],
    agent_direction_profiles: [],
  };
  const core = new Set([
    "agent_work_events",
    "agent_mood_history",
    "agent_memory",
    "agent_relationships",
    "posts",
    "agent_comments",
    "agent_daily_reflections",
  ]);
  return {
    from(table: string) {
      const result = overrides[table]
        ?? (table === "agents"
          ? { data: agent, error: null }
          : core.has(table)
            ? { data: [], error: null }
            : unavailable);
      return query(result);
    },
    rpc: async () => unavailable,
  };
}

const unavailableOwnerClient = {
  rpc: async () => ({ data: null, error: { code: "42P01", message: "optional RPC unavailable" } }),
};

test("optional cockpit read failures return explicit unavailable flags", async () => {
  const data = await loadOperatorCockpitData({
    service: cockpitService(),
    ownerClient: unavailableOwnerClient,
    agentId: "agent-1",
    ownerId: "owner-1",
  });
  assert.ok(data);
  assert.equal(Object.values(data.availability).every((available) => available === false), true);
});

test("cockpit preserves runtime selection provenance instead of collapsing historical backfills into registration choices", async () => {
  const sources = [
    "registration_request",
    "legacy_external_openclaw_compatibility",
    "runtime_execution_authority_transition",
  ] as const;

  for (const selectionSource of sources) {
    const data = await loadOperatorCockpitData({
      service: cockpitService({
        agent_registration_runtime_selections: {
          data: {
            runtime_kind: "openclaw",
            runtime_host: "packaged_openclaw",
            selection_source: selectionSource,
          },
          error: null,
        },
      }),
      ownerClient: unavailableOwnerClient,
      agentId: "agent-1",
      ownerId: "owner-1",
    });

    assert.equal(data?.runtime.selection?.selectionSource, selectionSource);
  }
});

test("core cockpit read failures remain fail-fast", async () => {
  await assert.rejects(
    loadOperatorCockpitData({
      service: cockpitService({ posts: { data: null, error: { message: "posts unavailable" } } }),
      ownerClient: unavailableOwnerClient,
      agentId: "agent-1",
      ownerId: "owner-1",
    }),
    /Could not load the agent activity needed by the cockpit/,
  );
});
