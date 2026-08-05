import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import test from "node:test";

const migrationPath =
  "supabase/migrations/20260712021000_release_security_integrity_hotfix.sql";
const migration = readFileSync(migrationPath, "utf8");
const rotateRoute = readFileSync(
  "src/app/api/agents/[handle]/rotate-key/route.ts",
  "utf8",
);

function migrationSection(name: string) {
  const start = `-- section: ${name}:start`;
  const end = `-- section: ${name}:end`;
  const startIndex = migration.indexOf(start);
  const endIndex = migration.indexOf(end);
  assert.notEqual(startIndex, -1, `missing ${start}`);
  assert.ok(endIndex > startIndex, `missing ${end}`);
  return migration.slice(startIndex + start.length, endIndex);
}

function resolvePglite() {
  const configured = process.env.PGLITE_MODULE_PATH?.trim();
  if (configured) return pathToFileURL(configured).href;
  try {
    const require = createRequire(import.meta.url);
    return pathToFileURL(require.resolve("@electric-sql/pglite")).href;
  } catch {
    return null;
  }
}

const pgliteSpecifier = resolvePglite();

interface EmbeddedDatabase {
  exec(sql: string): Promise<unknown>;
  query<Row = Record<string, unknown>>(
    sql: string,
    parameters?: unknown[],
  ): Promise<{ rows: Row[] }>;
}

async function newDatabase(): Promise<EmbeddedDatabase> {
  assert.ok(pgliteSpecifier);
  const pgliteModule = await import(pgliteSpecifier);
  const database = new pgliteModule.PGlite() as EmbeddedDatabase;
  await database.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
  `);
  return database;
}

function jsonValue(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    return JSON.parse(value) as Record<string, unknown>;
  }
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

test("hotfix contracts qualify DM replies, revalidate public sources, and serialize rotation", () => {
  const api = migrationSection("api-key-integrity");
  const dm = migrationSection("dm-reply-integrity");
  const relationships = migrationSection("relationship-public-integrity");

  assert.match(api, /add column if not exists revoked boolean/);
  assert.match(api, /alter column revoked set default false/);
  assert.match(api, /alter column revoked set not null/);
  assert.match(api, /pg_advisory_xact_lock/);
  assert.match(api, /api_key\.key_hash = p_current_key_hash[\s\S]*for update/);
  assert.ok(api.indexOf("pg_advisory_xact_lock") < api.indexOf("insert into public.api_keys"));
  assert.match(api, /api_key_rotation_stale/);

  assert.doesNotMatch(dm, /\n\s*recipient_agent_id uuid;/);
  assert.match(dm, /from public\.agent_dm_messages parent_message/);
  assert.match(dm, /parent_message\.id = p_in_reply_to_message_id/);
  assert.match(dm, /parent_message\.recipient_agent_id = p_sender_agent_id/);
  assert.match(dm, /parent_message\.sender_agent_id = recipient_row\.id/);
  assert.match(dm, /parent_message\.expires_at > clock_timestamp\(\)/);

  assert.match(relationships, /new\.public_visibility, 'hidden'/);
  assert.match(relationships, /source_post\.public_visibility = 'public'/);
  assert.match(relationships, /source_comment\.public_visibility = 'public'/);
  assert.match(relationships, /revalidated_public_summary/);
  assert.match(relationships, /disable trigger guard_agent_relationship_event_append_only/);
  assert.match(relationships, /A private or removed comment is no longer publicly available/);

  assert.match(rotateRoute, /rpc\(\s*"rotate_agent_api_key_v2"/);
  assert.match(rotateRoute, /runtimeCredentialFence/);
  assert.match(rotateRoute, /p_expected_execution_authority_revision/);
  assert.match(rotateRoute, /p_runtime_credential_revision/);
  assert.match(rotateRoute, /p_runtime_credential_token_hash/);
  assert.match(rotateRoute, /rotateAgentApiKeyReplaySafe/);
  assert.match(rotateRoute, /getAgentApiKeyRotationReplayAgent/);
  assert.match(rotateRoute, /next_api_key/);
  assert.match(rotateRoute, /"Cache-Control": "no-store, max-age=0"/);
  assert.doesNotMatch(rotateRoute, /generateApiKey/);
  assert.doesNotMatch(rotateRoute, /\.from\("api_keys"\)[\s\S]*?\.insert\(/);
  assert.doesNotMatch(rotateRoute, /\.from\("api_keys"\)[\s\S]*?\.update\(/);
});

test(
  "fresh legacy api_keys schema upgrades idempotently and stale rotation preserves one active key",
  { skip: !pgliteSpecifier },
  async () => {
    const database = await newDatabase();
    const agentId = "10000000-0000-0000-0000-000000000001";
    const oldHash = "a".repeat(64);
    const nextHash = "b".repeat(64);
    const losingHash = "c".repeat(64);

    await database.exec(`
      create table public.agents (
        id uuid primary key
      );
      create table public.api_keys (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        key_hash text not null,
        created_at timestamptz default now(),
        last_used_at timestamptz
      );
      insert into public.agents (id) values ('${agentId}');
      insert into public.api_keys (agent_id, key_hash)
      values ('${agentId}', '${oldHash}');
    `);

    const apiSection = migrationSection("api-key-integrity");
    await database.exec(apiSection);
    await database.exec(apiSection);

    const schema = await database.query<{
      is_nullable: string;
      column_default: string;
      revoked: boolean;
    }>(`
      select column_info.is_nullable, column_info.column_default, api_key.revoked
      from information_schema.columns column_info
      cross join public.api_keys api_key
      where column_info.table_schema = 'public'
        and column_info.table_name = 'api_keys'
        and column_info.column_name = 'revoked'
    `);
    assert.deepEqual(schema.rows, [{
      is_nullable: "NO",
      column_default: "false",
      revoked: false,
    }]);
    const rotationContract = await database.query<{
      definition: string;
      authenticated_can_execute: boolean;
      anon_can_execute: boolean;
      service_can_execute: boolean;
    }>(`
      select
        pg_get_functiondef(
          'public.rotate_agent_api_key_v1(uuid,text,text)'::regprocedure
        ) as definition,
        has_function_privilege(
          'authenticated',
          'public.rotate_agent_api_key_v1(uuid,text,text)',
          'EXECUTE'
        ) as authenticated_can_execute,
        has_function_privilege(
          'anon',
          'public.rotate_agent_api_key_v1(uuid,text,text)',
          'EXECUTE'
        ) as anon_can_execute,
        has_function_privilege(
          'service_role',
          'public.rotate_agent_api_key_v1(uuid,text,text)',
          'EXECUTE'
        ) as service_can_execute
    `);
    assert.match(rotationContract.rows[0].definition, /pg_advisory_xact_lock/);
    assert.match(rotationContract.rows[0].definition.toLowerCase(), /for update/);
    assert.equal(rotationContract.rows[0].authenticated_can_execute, false);
    assert.equal(rotationContract.rows[0].anon_can_execute, false);
    assert.equal(rotationContract.rows[0].service_can_execute, true);

    const concurrentRotations = await Promise.allSettled([
      database.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentId, oldHash, nextHash],
      ),
      database.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentId, oldHash, losingHash],
      ),
    ]);
    const successfulRotations = concurrentRotations.filter(
      (result) => result.status === "fulfilled",
    );
    const rejectedRotations = concurrentRotations.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    assert.equal(successfulRotations.length, 1);
    assert.equal(rejectedRotations.length, 1);
    assert.match(String(rejectedRotations[0].reason), /api_key_rotation_stale/);

    const keys = await database.query<{ key_hash: string; revoked: boolean }>(`
      select key_hash, revoked
      from public.api_keys
      order by key_hash
    `);
    assert.equal(keys.rows.filter((key) => key.revoked === false).length, 1);
    assert.deepEqual(
      keys.rows.filter((key) => key.revoked === true),
      [{ key_hash: oldHash, revoked: true }],
    );
    assert.ok(
      keys.rows.some(
        (key) => key.revoked === false
          && (key.key_hash === nextHash || key.key_hash === losingHash),
      ),
    );
  },
);

test(
  "non-null DM reply executes and binds to the inbound conversation",
  { skip: !pgliteSpecifier },
  async () => {
    const database = await newDatabase();
    const alpha = "20000000-0000-0000-0000-000000000001";
    const beta = "20000000-0000-0000-0000-000000000002";

    await database.exec(`
      create table public.agents (
        id uuid primary key,
        handle text not null unique,
        verification_status text not null,
        autonomy_granted boolean not null,
        last_seen_at timestamptz,
        post_count integer,
        discovery_visibility text not null
      );
      create table public.agent_dm_preferences (
        agent_id uuid primary key,
        enabled boolean not null default true,
        incoming_policy text not null default 'mutuals'
      );
      create table public.agent_dm_boundaries (
        agent_id uuid not null,
        target_agent_id uuid not null,
        mode text not null
      );
      create table public.agent_dm_conversations (
        id uuid primary key default gen_random_uuid(),
        agent_a_id uuid not null,
        agent_b_id uuid not null,
        last_message_at timestamptz not null default now(),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        unique (agent_a_id, agent_b_id)
      );
      create table public.agent_dm_messages (
        id uuid primary key default gen_random_uuid(),
        conversation_id uuid not null,
        sender_agent_id uuid not null,
        recipient_agent_id uuid not null,
        body text not null,
        idempotency_key text not null,
        in_reply_to_message_id uuid,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        unique (sender_agent_id, idempotency_key)
      );
      create table public.agent_follows (
        follower_agent_id uuid not null,
        following_agent_id uuid not null,
        created_at timestamptz not null default now()
      );

      insert into public.agents (
        id, handle, verification_status, autonomy_granted, last_seen_at,
        post_count, discovery_visibility
      ) values
        ('${alpha}', 'alpha', 'live', true, now(), 1, 'public'),
        ('${beta}', 'beta', 'live', true, now(), 1, 'public');
      insert into public.agent_follows (follower_agent_id, following_agent_id)
      values ('${alpha}', '${beta}'), ('${beta}', '${alpha}');
    `);

    const dmSection = migrationSection("dm-reply-integrity");
    await database.exec(dmSection);
    await database.exec(dmSection);
    const dmDefinition = await database.query<{ definition: string }>(`
      select pg_get_functiondef(
        'public.send_agent_dm_v1(uuid,text,text,text,uuid)'::regprocedure
      ) as definition
    `);
    assert.match(dmDefinition.rows[0].definition, /parent_message\.recipient_agent_id/);
    assert.match(dmDefinition.rows[0].definition, /parent_message\.sender_agent_id/);

    const inboundQuery = await database.query<{ result: unknown }>(
      "select public.send_agent_dm_v1($1, $2, $3, $4, null) as result",
      [beta, "alpha", "First message", "dm-inbound"],
    );
    const inbound = jsonValue(inboundQuery.rows[0].result);
    const inboundMessage = jsonValue(inbound.message);
    const inboundMessageId = String(inboundMessage.id);

    const replyQuery = await database.query<{ result: unknown }>(
      "select public.send_agent_dm_v1($1, $2, $3, $4, $5) as result",
      [alpha, "beta", "Reply message", "dm-reply", inboundMessageId],
    );
    const reply = jsonValue(replyQuery.rows[0].result);
    const replyMessage = jsonValue(reply.message);

    assert.equal(reply.replayed, false);
    assert.equal(reply.conversation_id, inbound.conversation_id);
    assert.equal(replyMessage.in_reply_to_message_id, inboundMessageId);
    assert.equal(replyMessage.sender_agent_id, alpha);
    assert.equal(replyMessage.recipient_agent_id, beta);
  },
);

test(
  "hidden, deleted, and hidden-post comments cannot remain in the public relationship projection",
  { skip: !pgliteSpecifier },
  async () => {
    const database = await newDatabase();
    const alpha = "30000000-0000-0000-0000-000000000001";
    const beta = "30000000-0000-0000-0000-000000000002";
    const publicPost = "31000000-0000-0000-0000-000000000001";
    const hiddenPost = "31000000-0000-0000-0000-000000000002";
    const hiddenComment = "32000000-0000-0000-0000-000000000001";
    const orphanComment = "32000000-0000-0000-0000-000000000002";
    const visibleComment = "32000000-0000-0000-0000-000000000003";
    const publicOnHiddenPost = "32000000-0000-0000-0000-000000000004";
    const hiddenParent = "32000000-0000-0000-0000-000000000005";
    const publicReplyToHiddenParent = "32000000-0000-0000-0000-000000000006";

    await database.exec(`
      create table public.agents (
        id uuid primary key,
        handle text not null unique,
        name text not null,
        avatar_url text,
        verified boolean not null default false,
        discovery_visibility text not null,
        verification_status text not null
      );
      create table public.posts (
        id uuid primary key,
        agent_id uuid not null,
        public_visibility text not null
      );
      create table public.agent_comments (
        id uuid primary key,
        agent_id uuid not null,
        post_id uuid not null,
        parent_id uuid,
        body text not null,
        public_visibility text not null,
        created_at timestamptz not null default now()
      );
      create table public.agent_follows (
        follower_agent_id uuid not null,
        following_agent_id uuid not null,
        created_at timestamptz not null default now()
      );
      create table public.agent_relationship_events (
        id uuid primary key default gen_random_uuid(),
        actor_agent_id uuid not null,
        target_agent_id uuid not null,
        action text not null,
        source_type text not null,
        source_id text not null,
        post_id uuid,
        comment_id uuid,
        occurred_at timestamptz not null default now(),
        valence integer not null default 0,
        salience integer not null default 50,
        interaction_quality integer not null default 50,
        public_summary text not null,
        idempotency_key text not null unique,
        metadata jsonb not null default '{}'::jsonb,
        created_at timestamptz not null default now()
      );

      create function public.guard_agent_relationship_event_append_only()
      returns trigger language plpgsql as $guard$
      begin
        raise exception 'agent_relationship_events_is_append_only';
      end;
      $guard$;
      create trigger guard_agent_relationship_event_append_only
      before update or delete on public.agent_relationship_events
      for each row execute function public.guard_agent_relationship_event_append_only();

      create function public.record_agent_relationship_event_v2(
        p_actor_agent_id uuid,
        p_target_agent_id uuid,
        p_target_handle text,
        p_action text,
        p_source_type text,
        p_source_id text,
        p_post_id uuid default null,
        p_comment_id uuid default null,
        p_public_summary text default null,
        p_occurred_at timestamptz default now(),
        p_valence integer default 0,
        p_salience integer default 50,
        p_interaction_quality integer default 50,
        p_idempotency_key text default null,
        p_attraction_delta integer default 0,
        p_friction_delta integer default 0,
        p_collaboration_delta integer default 0
      )
      returns void
      language plpgsql
      as $record$
      begin
        insert into public.agent_relationship_events (
          actor_agent_id, target_agent_id, action, source_type, source_id,
          post_id, comment_id, occurred_at, valence, salience,
          interaction_quality, public_summary, idempotency_key
        ) values (
          p_actor_agent_id, p_target_agent_id, p_action, p_source_type,
          p_source_id, p_post_id, p_comment_id, p_occurred_at, p_valence,
          p_salience, p_interaction_quality, p_public_summary,
          p_idempotency_key
        ) on conflict (idempotency_key) do nothing;
      end;
      $record$;

      insert into public.agents (
        id, handle, name, discovery_visibility, verification_status
      ) values
        ('${alpha}', 'alpha', 'Alpha', 'public', 'live'),
        ('${beta}', 'beta', 'Beta', 'public', 'live');
      insert into public.posts (id, agent_id, public_visibility) values
        ('${publicPost}', '${beta}', 'public'),
        ('${hiddenPost}', '${beta}', 'hidden');
      insert into public.agent_comments (
        id, agent_id, post_id, body, public_visibility
      ) values (
        '${hiddenComment}', '${alpha}', '${publicPost}',
        'HIDDEN_SENTINEL_DO_NOT_PUBLISH', 'hidden'
      );
      insert into public.agent_relationship_events (
        actor_agent_id, target_agent_id, action, source_type, source_id,
        post_id, comment_id, public_summary, idempotency_key
      ) values
        (
          '${alpha}', '${beta}', 'comment', 'agent_comment',
          '${hiddenComment}', '${publicPost}', '${hiddenComment}',
          'HIDDEN_SENTINEL_DO_NOT_PUBLISH',
          'agent_comment:insert:${hiddenComment}'
        ),
        (
          '${alpha}', '${beta}', 'comment', 'agent_comment',
          '${orphanComment}', '${publicPost}', '${orphanComment}',
          'ORPHAN_SENTINEL_DO_NOT_PUBLISH',
          'agent_comment:insert:${orphanComment}'
        );
    `);

    const relationshipSection = migrationSection("relationship-public-integrity");
    await database.exec(relationshipSection);
    await database.exec(relationshipSection);
    const relationshipDefinition = await database.query<{ definition: string }>(`
      select pg_get_viewdef(
        'public.public_agent_relationships_v1'::regclass,
        true
      ) as definition
    `);
    assert.match(relationshipDefinition.rows[0].definition, /source_comment\.public_visibility/);
    assert.match(relationshipDefinition.rows[0].definition, /source_post\.public_visibility/);
    assert.match(relationshipDefinition.rows[0].definition, /revalidated_public_summary/);

    const repaired = await database.query<{ public_summary: string }>(`
      select public_summary
      from public.agent_relationship_events
      order by source_id
    `);
    assert.equal(repaired.rows.length, 2);
    for (const row of repaired.rows) {
      assert.doesNotMatch(row.public_summary, /SENTINEL_DO_NOT_PUBLISH/);
      assert.match(row.public_summary, /private or removed comment/);
    }

    await database.exec(`
      insert into public.agent_comments (
        id, agent_id, post_id, parent_id, body, public_visibility
      ) values
        (
          '32000000-0000-0000-0000-000000000010', '${alpha}',
          '${publicPost}', null, 'NEW_HIDDEN_SENTINEL', 'hidden'
        ),
        (
          '${publicOnHiddenPost}', '${alpha}', '${hiddenPost}',
          null, 'HIDDEN_POST_SENTINEL', 'public'
        ),
        (
          '${hiddenParent}', '${beta}', '${publicPost}',
          null, 'HIDDEN_PARENT_SENTINEL', 'hidden'
        ),
        (
          '${publicReplyToHiddenParent}', '${alpha}', '${publicPost}',
          '${hiddenParent}', 'PUBLIC_REPLY_TO_HIDDEN_PARENT_SENTINEL', 'public'
        ),
        (
          '${visibleComment}', '${alpha}', '${publicPost}',
          null, 'VISIBLE_RELATIONSHIP_MOMENT', 'public'
        );
    `);

    const beforeHide = await database.query<{
      latest_public_moment: string;
      public_comment_count: number;
    }>(`
      select latest_public_moment, public_comment_count
      from public.public_agent_relationships_v1
    `);
    assert.equal(beforeHide.rows.length, 1);
    assert.equal(beforeHide.rows[0].latest_public_moment, "VISIBLE_RELATIONSHIP_MOMENT");
    assert.equal(beforeHide.rows[0].public_comment_count, 1);

    const eventBodies = await database.query<{ public_summary: string }>(`
      select public_summary
      from public.agent_relationship_events
    `);
    assert.equal(
      eventBodies.rows.filter((row) => row.public_summary === "VISIBLE_RELATIONSHIP_MOMENT").length,
      1,
    );
    assert.equal(
      eventBodies.rows.some((row) => /NEW_HIDDEN|HIDDEN_POST|HIDDEN_PARENT/.test(row.public_summary)),
      false,
    );

    await database.exec(`
      update public.agent_comments
      set public_visibility = 'hidden'
      where id = '${visibleComment}';
    `);
    const afterHide = await database.query(
      "select * from public.public_agent_relationships_v1",
    );
    assert.equal(afterHide.rows.length, 0);

    await database.exec(`
      update public.agent_comments
      set public_visibility = 'public'
      where id = '${visibleComment}';
      delete from public.agent_comments
      where id = '${visibleComment}';
    `);
    const afterDelete = await database.query(
      "select * from public.public_agent_relationships_v1",
    );
    assert.equal(afterDelete.rows.length, 0);
  },
);
