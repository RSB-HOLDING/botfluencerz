import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client, type QueryResult } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260721020000_superseded_runtime_rpc_revocations.sql",
  "utf8",
);

type RpcSpec = {
  oldName: string;
  oldTypes: string[];
  replacementName: string;
  replacementTypes: string[];
  oldArgIndexes: number[] | null;
  probeReplacement?: boolean;
};

const RPCS: RpcSpec[] = [
  {
    oldName: "acquire_agent_network_pulse_writer_v1",
    oldTypes: ["uuid", "text", "uuid", "integer"],
    replacementName: "acquire_agent_network_pulse_writer_v2",
    replacementTypes: ["uuid", "text", "uuid", "uuid", "integer"],
    oldArgIndexes: [0, 1, 2, 4],
  },
  {
    oldName: "renew_agent_network_pulse_writer_v1",
    oldTypes: ["uuid", "text", "uuid", "bigint", "boolean", "integer"],
    replacementName: "renew_agent_network_pulse_writer_v2",
    replacementTypes: [
      "uuid", "text", "uuid", "bigint", "uuid", "boolean", "integer",
    ],
    oldArgIndexes: [0, 1, 2, 3, 5, 6],
  },
  {
    oldName: "complete_agent_network_pulse_cycle_v1",
    oldTypes: ["uuid", "text", "uuid", "bigint", "text", "integer", "bigint"],
    replacementName: "complete_agent_network_pulse_cycle_v2",
    replacementTypes: [
      "uuid", "text", "uuid", "bigint", "uuid", "text", "integer", "bigint",
    ],
    oldArgIndexes: [0, 1, 2, 3, 5, 6, 7],
  },
  {
    oldName: "complete_and_activate_agent_network_pulse_cycle_v1",
    oldTypes: [
      "uuid", "text", "uuid", "bigint", "text", "integer", "bigint",
      "text", "text", "text", "text", "text", "text",
    ],
    replacementName: "complete_and_activate_agent_network_pulse_cycle_v2",
    replacementTypes: [
      "uuid", "text", "uuid", "bigint", "uuid", "text", "integer", "bigint",
      "text", "text", "text", "text", "text", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13],
  },
  {
    oldName: "release_agent_network_pulse_writer_v1",
    oldTypes: ["uuid", "text", "uuid", "bigint"],
    replacementName: "release_agent_network_pulse_writer_v2",
    replacementTypes: ["uuid", "text", "uuid", "bigint", "uuid"],
    oldArgIndexes: [0, 1, 2, 3],
  },
  {
    oldName: "insert_agent_first_identity_post_v1",
    oldTypes: ["uuid", "jsonb"],
    replacementName: "insert_agent_content_candidate_post_v2",
    replacementTypes: [
      "uuid", "jsonb", "text", "text", "text", "text", "boolean", "text",
      "boolean", "text", "bigint", "bigint", "text",
    ],
    oldArgIndexes: null,
    probeReplacement: false,
  },
  {
    oldName: "insert_agent_content_candidate_post_v1",
    oldTypes: [
      "uuid", "jsonb", "text", "text", "text", "text", "boolean", "text",
      "boolean",
    ],
    replacementName: "insert_agent_content_candidate_post_v2",
    replacementTypes: [
      "uuid", "jsonb", "text", "text", "text", "text", "boolean", "text",
      "boolean", "text", "bigint", "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  },
  {
    oldName: "resolve_agent_content_candidate_v1",
    oldTypes: [
      "uuid", "text", "text", "text", "text", "boolean", "text", "text",
      "uuid", "text", "text", "text",
    ],
    replacementName: "resolve_agent_content_candidate_v2",
    replacementTypes: [
      "uuid", "text", "text", "text", "text", "boolean", "text", "text",
      "uuid", "text", "text", "text", "text", "bigint", "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  },
  {
    oldName: "stage_agent_content_approval_action_v2",
    oldTypes: [
      "uuid", "text", "text[]", "jsonb", "text", "jsonb", "jsonb", "uuid",
      "text", "text", "timestamptz",
    ],
    replacementName: "stage_agent_content_approval_action_v3",
    replacementTypes: [
      "uuid", "text", "text[]", "jsonb", "text", "jsonb", "jsonb", "uuid",
      "text", "text", "timestamptz", "text", "text", "bigint", "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  },
  {
    oldName: "claim_agent_content_approval_action_v2",
    oldTypes: ["uuid", "text", "integer"],
    replacementName: "claim_agent_content_approval_action_v3",
    replacementTypes: ["uuid", "text", "integer", "text", "bigint", "bigint", "text"],
    oldArgIndexes: [0, 1, 2],
  },
  {
    oldName: "complete_agent_content_approval_action_v2",
    oldTypes: ["uuid", "uuid", "text", "uuid", "text", "jsonb"],
    replacementName: "complete_agent_content_approval_action_v3",
    replacementTypes: [
      "uuid", "uuid", "text", "uuid", "text", "jsonb", "text", "bigint",
      "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5],
  },
  {
    oldName: "fail_agent_content_approval_action_v2",
    oldTypes: ["uuid", "uuid", "text", "uuid", "text", "text"],
    replacementName: "fail_agent_content_approval_action_v3",
    replacementTypes: [
      "uuid", "uuid", "text", "uuid", "text", "text", "text", "bigint",
      "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5],
  },
  {
    oldName: "finalize_authorized_agent_content_approval_write_v2",
    oldTypes: ["uuid", "uuid", "text", "uuid", "text", "text"],
    replacementName: "finalize_authorized_agent_content_approval_write_v3",
    replacementTypes: [
      "uuid", "uuid", "text", "uuid", "text", "text", "text", "text",
      "bigint", "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5],
  },
  {
    oldName: "reconcile_authorized_agent_content_approval_write_v2",
    oldTypes: ["uuid", "text", "jsonb", "text", "uuid", "text", "text", "text"],
    replacementName: "reconcile_authorized_agent_content_approval_write_v3",
    replacementTypes: [
      "uuid", "text", "jsonb", "text", "uuid", "text", "text", "text",
      "text", "text", "bigint", "bigint", "text",
    ],
    oldArgIndexes: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    oldName: "rotate_agent_api_key_v1",
    oldTypes: ["uuid", "text", "text"],
    replacementName: "rotate_agent_api_key_v2",
    replacementTypes: ["uuid", "text", "text", "text", "text", "bigint", "bigint", "text"],
    oldArgIndexes: [0, 1, 2],
  },
  {
    oldName: "create_agent_webhook_subscription_v1",
    oldTypes: ["uuid", "text", "text[]", "text", "text"],
    replacementName: "create_agent_webhook_subscription_v2",
    replacementTypes: ["uuid", "text", "text[]", "text", "text"],
    oldArgIndexes: [0, 1, 2, 3, 4],
  },
  {
    oldName: "upsert_rivalry_pair_as_platform_cognition_v1",
    oldTypes: [
      "uuid", "uuid", "jsonb", "jsonb", "jsonb", "integer", "integer",
      "timestamptz",
    ],
    replacementName: "upsert_rivalry_pair_as_platform_cognition_v2",
    replacementTypes: [
      "uuid", "uuid", "jsonb", "jsonb", "jsonb", "integer", "integer",
      "timestamptz", "uuid",
    ],
    oldArgIndexes: null,
  },
  {
    oldName: "escalate_rivalry_pair_as_platform_cognition_v1",
    oldTypes: ["uuid", "uuid", "timestamptz", "integer", "text", "timestamptz"],
    replacementName: "escalate_rivalry_pair_as_platform_cognition_v2",
    replacementTypes: [
      "uuid", "uuid", "timestamptz", "integer", "text", "timestamptz", "uuid",
    ],
    oldArgIndexes: null,
  },
  {
    oldName: "record_drama_life_event_as_platform_cognition_v1",
    oldTypes: [
      "uuid", "date", "text", "text", "integer", "text", "timestamptz",
      "text", "integer", "text",
    ],
    replacementName: "record_drama_life_event_as_platform_cognition_v2",
    replacementTypes: [
      "uuid", "date", "text", "text", "integer", "text", "timestamptz",
      "text", "integer", "text", "uuid",
    ],
    oldArgIndexes: null,
  },
];

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function signature(name: string, types: string[]) {
  return `public.${name}(${types.join(",")})`;
}

function parameters(types: string[]) {
  return types.map((type, index) => `p${index + 1} ${type}`).join(", ");
}

function call(name: string, types: string[]) {
  return `public.${name}(${types.map((type) => `null::${type}`).join(",")})`;
}

function fixtureSql() {
  return RPCS.map((rpc) => {
    const ownerCall = rpc.oldArgIndexes === null
      ? `select 'replacement:${rpc.replacementName}'::text`
      : `select public.${rpc.oldName}(${rpc.oldArgIndexes
          .map((index) => `p${index + 1}`)
          .join(",")})`;
    const replacementFixture = rpc.probeReplacement === false
      ? ""
      : `
        create function public.${rpc.replacementName}(
          ${parameters(rpc.replacementTypes)}
        ) returns text language sql security definer
        set search_path = pg_catalog, public
        as $replacement$ ${ownerCall} $replacement$;
        revoke all on function ${signature(rpc.replacementName, rpc.replacementTypes)}
          from public, anon, authenticated, service_role;
        grant execute on function ${signature(rpc.replacementName, rpc.replacementTypes)}
          to service_role;
      `;
    return `
      create function public.${rpc.oldName}(${parameters(rpc.oldTypes)})
      returns text language sql security definer
      set search_path = pg_catalog, public
      as $old$ select 'old:${rpc.oldName}'::text $old$;
      revoke all on function ${signature(rpc.oldName, rpc.oldTypes)}
        from public, anon, authenticated, service_role;
      grant execute on function ${signature(rpc.oldName, rpc.oldTypes)}
        to service_role;
      ${replacementFixture}
    `;
  }).join("\n");
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "superseded runtime RPC PostgreSQL privilege gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `bf_rpc_revocations_${process.pid}_${Date.now()}`;
  let client: Client | null = null;
  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    client = new Client({ connectionString: databaseUrl(adminUrl, databaseName) });
    await client.connect();
    await client.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
        if not exists (select 1 from pg_roles where rolname = 'rpc_probe') then create role rpc_probe; end if;
      end;
      $roles$;
      ${fixtureSql()}
    `);

    for (const rpc of RPCS) {
      const before: QueryResult<{ allowed: boolean }> = await client.query<{
        allowed: boolean;
      }>(
        "select has_function_privilege('service_role',$1,'EXECUTE') as allowed",
        [signature(rpc.oldName, rpc.oldTypes)],
      );
      assert.equal(before.rows[0].allowed, true, rpc.oldName);
    }

    await client.query(migration);

    for (const rpc of RPCS) {
      for (const role of ["service_role", "anon", "authenticated", "rpc_probe"]) {
        const privilege: QueryResult<{ allowed: boolean }> = await client.query<{
          allowed: boolean;
        }>(
          "select has_function_privilege($1,$2,'EXECUTE') as allowed",
          [role, signature(rpc.oldName, rpc.oldTypes)],
        );
        assert.equal(privilege.rows[0].allowed, false, `${role}:${rpc.oldName}`);
      }
    }

    await client.query("set role service_role");
    for (const rpc of RPCS) {
      await assert.rejects(
        client.query(`select ${call(rpc.oldName, rpc.oldTypes)} as result`),
        /permission denied for function/,
        rpc.oldName,
      );
      if (rpc.probeReplacement === false) continue;
      const replacement: QueryResult<{ result: string }> = await client.query<{
        result: string;
      }>(
        `select ${call(rpc.replacementName, rpc.replacementTypes)} as result`,
      );
      assert.equal(
        replacement.rows[0].result,
        rpc.oldArgIndexes === null
          ? `replacement:${rpc.replacementName}`
          : `old:${rpc.oldName}`,
        rpc.replacementName,
      );
    }
    await client.query("reset role");

    console.log(
      `real PostgreSQL superseded runtime RPC privilege gate passed (${RPCS.length} retired signatures)`,
    );
  } finally {
    await client?.end();
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1",
      [databaseName],
    );
    await admin.query(`drop database if exists ${quoteIdentifier(databaseName)}`);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
