import { Client } from "pg";
import { supportDeletionReadinessState } from "../src/lib/support-deletion-readiness";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RequestRow = {
  id: string;
  kind: "account_deletion" | "agent_deletion";
  status: string;
  requester_user_id: string | null;
  agent_id: string | null;
  redaction_reason: string | null;
  evidence_target_id: string | null;
  evidence_redaction_reason: string | null;
  evidence_redacted_at: string | null;
  evidence_verified_at: string | null;
};

type ForeignKeyRow = {
  constraint_name: string;
  child_schema: string;
  child_table: string;
  child_columns: string[];
  target_columns: string[];
  delete_action: string;
};

const DELETE_ACTIONS: Record<string, string> = {
  a: "no_action",
  r: "restrict",
  c: "cascade",
  n: "set_null",
  d: "set_default",
};

function argument(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? "";
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function foreignKeys(client: Client, target: "public.users" | "public.agents") {
  const result = await client.query<ForeignKeyRow>(`
    select
      constraint_row.conname as constraint_name,
      child_namespace.nspname as child_schema,
      child_table.relname as child_table,
      pg_catalog.array_agg(child_column.attname order by key_pair.ordinality) as child_columns,
      pg_catalog.array_agg(target_column.attname order by key_pair.ordinality) as target_columns,
      constraint_row.confdeltype::text as delete_action
    from pg_catalog.pg_constraint constraint_row
    join pg_catalog.pg_class child_table
      on child_table.oid = constraint_row.conrelid
    join pg_catalog.pg_namespace child_namespace
      on child_namespace.oid = child_table.relnamespace
    join lateral pg_catalog.unnest(constraint_row.conkey, constraint_row.confkey)
      with ordinality as key_pair(child_attnum, target_attnum, ordinality) on true
    join pg_catalog.pg_attribute child_column
      on child_column.attrelid = constraint_row.conrelid
      and child_column.attnum = key_pair.child_attnum
    join pg_catalog.pg_attribute target_column
      on target_column.attrelid = constraint_row.confrelid
      and target_column.attnum = key_pair.target_attnum
    where constraint_row.contype = 'f'
      and constraint_row.confrelid = $1::pg_catalog.regclass
    group by
      constraint_row.conname,
      child_namespace.nspname,
      child_table.relname,
      constraint_row.confdeltype
    order by child_namespace.nspname, child_table.relname, constraint_row.conname
  `, [target]);
  return result.rows;
}

async function countReferences(client: Client, foreignKey: ForeignKeyRow, targetIds: string[]) {
  if (foreignKey.child_columns.length !== 1
    || foreignKey.target_columns.length !== 1
    || foreignKey.target_columns[0] !== "id") {
    return null;
  }
  const relation = `${quoteIdentifier(foreignKey.child_schema)}.${quoteIdentifier(foreignKey.child_table)}`;
  const column = quoteIdentifier(foreignKey.child_columns[0]!);
  const result = await client.query<{ matching_rows: string }>(
    `select pg_catalog.count(*)::text as matching_rows from ${relation} where ${column} = any($1::uuid[])`,
    [targetIds],
  );
  return Number(result.rows[0]?.matching_rows ?? 0);
}

async function main() {
  const requestId = argument("request-id");
  const connectionString = process.env.SUPPORT_DELETION_DATABASE_URL?.trim();
  if (!UUID.test(requestId)) {
    throw new Error("Pass a valid --request-id=<uuid>.");
  }
  if (!connectionString) {
    throw new Error("Set SUPPORT_DELETION_DATABASE_URL to a direct PostgreSQL audit connection.");
  }

  const client = new Client({
    connectionString,
    application_name: "botfluencerz-support-deletion-readiness-read-only",
  });
  await client.connect();
  try {
    await client.query("begin transaction isolation level repeatable read read only");
    await client.query("set local statement_timeout = '10s'");
    await client.query("set local lock_timeout = '2s'");

    const requestResult = await client.query<RequestRow>(`
      select
        request.id,
        request.kind,
        request.status,
        request.requester_user_id,
        request.agent_id,
        request.metadata ->> 'redaction_reason' as redaction_reason,
        evidence.target_id as evidence_target_id,
        evidence.redaction_reason as evidence_redaction_reason,
        evidence.redacted_at::text as evidence_redacted_at,
        evidence.verified_at::text as evidence_verified_at
      from public.support_requests request
      left join public.support_request_deletion_evidence evidence
        on evidence.support_request_id = request.id
      where request.id = $1
    `, [requestId]);
    const request = requestResult.rows[0];
    if (!request || !["account_deletion", "agent_deletion"].includes(request.kind)) {
      throw new Error("Deletion support request not found.");
    }

    const userIds = request.kind === "account_deletion"
      ? [request.requester_user_id ?? request.evidence_target_id].filter((value): value is string => Boolean(value))
      : [];
    let agentIds = request.kind === "agent_deletion"
      ? [request.agent_id ?? request.evidence_target_id].filter((value): value is string => Boolean(value))
      : [];
    if (userIds.length > 0) {
      const owned = await client.query<{ id: string }>(
        "select id from public.agents where owner_id = any($1::uuid[]) order by id",
        [userIds],
      );
      agentIds = owned.rows.map((row) => row.id);
    }

    const references: Array<Record<string, unknown>> = [];
    for (const [target, ids] of [["public.users", userIds], ["public.agents", agentIds]] as const) {
      if (ids.length === 0) continue;
      for (const foreignKey of await foreignKeys(client, target)) {
        const matchingRows = await countReferences(client, foreignKey, ids);
        references.push({
          target,
          constraint: foreignKey.constraint_name,
          relation: `${foreignKey.child_schema}.${foreignKey.child_table}`,
          columns: foreignKey.child_columns,
          on_delete: DELETE_ACTIONS[foreignKey.delete_action] ?? "unknown",
          matching_rows: matchingRows,
          blocker: matchingRows === null
            || (matchingRows > 0 && ["a", "r"].includes(foreignKey.delete_action)),
        });
      }
    }

    const blockers = references.filter((reference) => reference.blocker === true);
    const targetId = request.kind === "account_deletion"
      ? userIds[0] ?? null
      : agentIds[0] ?? null;
    let publicTargetPresent = false;
    let authPrincipalPresent: boolean | null = null;
    if (targetId) {
      const publicPresence = await client.query<{ present: boolean }>(
        request.kind === "account_deletion"
          ? "select exists(select 1 from public.users where id = $1) as present"
          : "select exists(select 1 from public.agents where id = $1) as present",
        [targetId],
      );
      publicTargetPresent = publicPresence.rows[0]?.present === true;
      if (request.kind === "account_deletion") {
        const authPresence = await client.query<{ present: boolean }>(
          "select exists(select 1 from auth.users where id = $1) as present",
          [targetId],
        );
        authPrincipalPresent = authPresence.rows[0]?.present === true;
      }
    }
    const readiness = supportDeletionReadinessState({
      kind: request.kind,
      status: request.status,
      blockerCount: blockers.length,
      targetResolvable: targetId !== null,
      publicTargetPresent,
      authPrincipalPresent,
      redactionEvidenceRecorded: request.evidence_redacted_at !== null,
      redactionEvidenceVerified: request.evidence_verified_at !== null
        && request.evidence_target_id === null,
      metadataMatchesEvidence: request.redaction_reason !== null
        && request.redaction_reason === request.evidence_redaction_reason,
    });
    const report = {
      mode: "read_only",
      scope: "database deletion/redaction readiness; this report is not an erasure certificate",
      request: { id: request.id, kind: request.kind, status: request.status },
      evidence: {
        redaction_reason: request.evidence_redaction_reason,
        redacted_at: request.evidence_redacted_at,
        verified_at: request.evidence_verified_at,
        database_redaction_proven: readiness.databaseRedactionProven,
      },
      target_inventory: {
        user_count: userIds.length,
        owned_or_requested_agent_count: agentIds.length,
        public_target_present: publicTargetPresent,
        auth_principal_present: authPrincipalPresent,
      },
      foreign_key_references: references,
      blockers,
      readiness_state: readiness.state,
      database_delete_ready: readiness.databaseDeleteReady,
      ready_to_complete: readiness.readyToComplete,
      next_action: readiness.nextAction,
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = ["pre_delete_ready", "ready_to_complete", "completed_proven"].includes(readiness.state)
      ? 0
      : 2;
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.end();
  }
}

main().catch((error) => {
  process.stderr.write(`support deletion readiness audit failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exitCode = 1;
});
