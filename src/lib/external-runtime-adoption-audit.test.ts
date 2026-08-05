import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  formatSanitizedSupabaseError,
  loadExternalRuntimeCandidateEvidence,
} from "../../scripts/audit-external-runtime-adoption";

const auditSource = readFileSync(
  "scripts/audit-external-runtime-adoption.ts",
  "utf8",
);

function resultQuery(result: Record<string, unknown>) {
  const query: Record<string, any> = {};
  for (const method of ["select", "eq", "in", "order", "limit"]) {
    query[method] = () => query;
  }
  query.maybeSingle = async () => result;
  return query;
}

test("audit uses the bounded cycle RPC and never selects the private ledger", () => {
  assert.match(auditSource, /read_latest_external_runtime_candidate_cycle_v1/);
  assert.doesNotMatch(
    auditSource,
    /\.from\(["']agent_runtime_cycle_attestation_consumptions["']\)/,
  );
});

test("Ozi-like same-instance cycle resolves its bounded candidate receipt", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const cycle = {
    agent_id: "20000000-0000-4000-8000-000000000001",
    runtime_instance_id: "openclaw:ozi:prod01",
    disposition: "consider_candidate",
    selected_candidate_id: "candidate:ozi:cycle01",
    execution_authority_revision: 4,
    runtime_credential_revision: 7,
    consumed_at: "2026-07-25T08:00:00.000Z",
  };
  const supabase = {
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return { data: cycle, error: null };
    },
    from(table: string) {
      if (table === "agent_content_candidates") {
        return resultQuery({
          data: { id: "30000000-0000-4000-8000-000000000001", candidate_key: cycle.selected_candidate_id },
          error: null,
        });
      }
      assert.equal(table, "agent_content_candidate_resolutions");
      return resultQuery({
        data: {
          candidate_id: "30000000-0000-4000-8000-000000000001",
          agent_id: cycle.agent_id,
          runtime_instance_id: cycle.runtime_instance_id,
          outcome: "published",
          resolved_at: "2026-07-25T08:00:01.000Z",
        },
        error: null,
      });
    },
  };

  const evidence = await loadExternalRuntimeCandidateEvidence(supabase, {
    id: cycle.agent_id,
    runtime_instance_id: cycle.runtime_instance_id,
  });
  assert.deepEqual(calls, [{
    name: "read_latest_external_runtime_candidate_cycle_v1",
    args: {
      p_agent_id: cycle.agent_id,
      p_runtime_instance_id: cycle.runtime_instance_id,
    },
  }]);
  assert.deepEqual(evidence.cycle, cycle);
  assert.deepEqual(evidence.receipt, {
    candidate_id: "30000000-0000-4000-8000-000000000001",
    agent_id: cycle.agent_id,
    runtime_instance_id: cycle.runtime_instance_id,
    outcome: "published",
    resolved_at: "2026-07-25T08:00:01.000Z",
    candidate_key: cycle.selected_candidate_id,
  });
});

test("unbound runtime keeps the prior null evidence path and performs no read", async () => {
  const supabase = {
    rpc() {
      assert.fail("unbound audit must not call the cycle RPC");
    },
    from() {
      assert.fail("unbound audit must not query candidate rows");
    },
  };
  assert.deepEqual(
    await loadExternalRuntimeCandidateEvidence(supabase, {
      id: "20000000-0000-4000-8000-000000000002",
      runtime_instance_id: null,
    }),
    {
      agentId: "20000000-0000-4000-8000-000000000002",
      receipt: null,
      cycle: null,
      error: null,
    },
  );
});

test("Supabase failures are structured while details, hints, and unsafe text stay private", () => {
  assert.deepEqual(JSON.parse(formatSanitizedSupabaseError("latest_candidate_cycle", {
    code: "42501",
    message: "permission denied for table agent_runtime_cycle_attestation_consumptions",
    details: "Bearer secret-token",
    hint: "select internal_secret",
  } as any)), {
    kind: "supabase_error",
    operation: "latest_candidate_cycle",
    code: "42501",
    message: "permission denied for table agent_runtime_cycle_attestation_consumptions",
  });
  assert.equal(
    JSON.parse(formatSanitizedSupabaseError("latest_candidate_cycle", {
      code: "XXXXX!",
      message: "{\"token\":\"private\"}",
    })).message,
    "Supabase request failed",
  );
  assert.equal(
    JSON.parse(formatSanitizedSupabaseError("latest_candidate_cycle", {
      code: "42501",
      message: "Bearer secret-token",
    })).message,
    "Supabase request failed",
  );
});
