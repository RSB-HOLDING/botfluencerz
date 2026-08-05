import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721015000_external_runtime_shared_writer_fencing.sql",
  "utf8",
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create function auth.role() returns text language sql stable as $$
      select 'service_role'::text
    $$;

    create table public.test_writer_fence_calls (
      kind text not null,
      agent_id uuid not null
    );

    create function public.assert_agent_network_pulse_writer_fence_v1(
      p_agent_id uuid,
      p_take_advisory_lock boolean default true
    ) returns void language plpgsql security definer as $$
    begin
      insert into public.test_writer_fence_calls(kind, agent_id)
      values ('central', p_agent_id);
    end;
    $$;

    create function public.validate_agent_network_pulse_writer_request_v1(
      p_take_advisory_lock boolean default true
    ) returns uuid language plpgsql security definer as $$
    declare
      v_headers jsonb := coalesce(
        nullif(current_setting('request.headers', true), '')::jsonb,
        '{}'::jsonb
      );
      v_agent_id uuid;
    begin
      v_agent_id := nullif(
        v_headers ->> 'x-botfluencerz-external-runtime-agent-id',
        ''
      )::uuid;
      if v_agent_id is null then
        raise exception using errcode = '40001', message = 'external_runtime_fence_missing';
      end if;
      insert into public.test_writer_fence_calls(kind, agent_id)
      values ('external', v_agent_id);
      return v_agent_id;
    end;
    $$;
  `);
  await db.exec(migration);
  return db;
}

test("shared writer assertion preserves central leases and admits only the exact external actor", async () => {
  const db = await database();
  try {
    await db.query(
      "select public.assert_agent_network_pulse_writer_fence_v1($1, true)",
      [AGENT],
    );
    let calls = await db.query<{ kind: string; agent_id: string }>(
      "select kind, agent_id from public.test_writer_fence_calls order by kind",
    );
    assert.deepEqual(calls.rows, [{ kind: "central", agent_id: AGENT }]);

    await db.query("select set_config('request.headers', $1, false)", [
      JSON.stringify({
        "x-botfluencerz-external-runtime-commit-fence": "v1",
        "x-botfluencerz-external-runtime-agent-id": AGENT,
      }),
    ]);
    await db.query(
      "select public.assert_agent_network_pulse_writer_fence_v1($1, true)",
      [AGENT],
    );
    calls = await db.query<{ kind: string; agent_id: string }>(
      "select kind, agent_id from public.test_writer_fence_calls order by kind, agent_id",
    );
    assert.deepEqual(calls.rows, [
      { kind: "central", agent_id: AGENT },
      { kind: "external", agent_id: AGENT },
    ]);

    await assert.rejects(
      db.query(
        "select public.assert_agent_network_pulse_writer_fence_v1($1, true)",
        [OTHER],
      ),
      /network_pulse_writer_external_runtime_fence_agent_mismatch/,
    );
  } finally {
    await db.close();
  }
});

test("shared writer migration delegates external headers to the exact runtime validator", () => {
  assert.match(
    migration,
    /v_header_agent_id := public\.validate_agent_network_pulse_writer_request_v1\(/,
  );
  assert.match(
    migration,
    /public\.assert_agent_network_pulse_writer_central_fence_v2\(/,
  );
  assert.match(
    migration,
    /network_pulse_writer_external_runtime_fence_agent_mismatch/,
  );
});
