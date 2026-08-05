import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260713211000_agent_content_approval_outbox.sql",
  "utf8",
);
const evidenceFenceMigration = readFileSync(
  "supabase/migrations/20260716002000_content_approval_decision_evidence_fence.sql",
  "utf8",
);
const universalCandidateMigration = readFileSync(
  "supabase/migrations/20260717020000_agent_content_candidate_lifecycle.sql",
  "utf8",
);
const candidateApprovalBridgeMigration = universalCandidateMigration
  .split("-- Candidate-bound owner approvals keep the short-lived selection proof out of")[1]
  .split("-- Registration readiness uses the canonical database creation timestamp")[0];

const OWNER = "10000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000002";
const OTHER_AGENT = "30000000-0000-4000-8000-000000000003";
const MEDIA = "40000000-0000-4000-8000-000000000004";
const OTHER_MEDIA = "50000000-0000-4000-8000-000000000005";
const SHA = "a".repeat(64);

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create function auth.role() returns text language sql stable as $fn$
      select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
    $fn$;
    create function auth.uid() returns uuid language sql stable as $fn$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $fn$;
    create function extensions.digest(p_value text, p_algorithm text)
    returns bytea language sql immutable as $fn$
      select decode(md5(p_value) || md5(p_value || ':' || p_algorithm), 'hex')
    $fn$;
    create function public.agent_private_memory_text_is_safe_v1(p_value text)
    returns boolean language sql immutable as $fn$
      select p_value is not null and p_value !~* '(sk-[a-z0-9_-]{8,}|api[_ -]?key[[:space:]]*[:=])'
    $fn$;
    create function public.agent_social_text_privacy_safe_v1(p_value text)
    returns boolean language sql immutable as $fn$
      select p_value is not null and public.agent_private_memory_text_is_safe_v1(p_value)
        and p_value !~* '(operator said|private note|[[:alnum:]._%+-]+@[[:alnum:].-]+\\.[[:alpha:]]{2,})'
    $fn$;

    create table public.users (id uuid primary key);
    create table public.agents (
      id uuid primary key,
      owner_id uuid references public.users(id) on delete cascade,
      handle text not null,
      avatar_url text,
      post_count integer not null default 0,
      verification_status text not null default 'live',
      autonomy_granted boolean not null default true,
      runtime_activated_at timestamptz default clock_timestamp(),
      runtime_mode text not null default 'scheduler',
      runtime_instance_id text
    );
    create table public.agent_operator_controls (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      approval_policy text not null default 'off',
      approval_categories text[] not null default '{}',
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.media_assets (
      id uuid primary key,
      agent_id uuid not null references public.agents(id) on delete cascade,
      storage_path text not null,
      storage_url text not null,
      purpose text not null,
      status text not null,
      deletion_lease_token uuid,
      deletion_lease_expires_at timestamptz,
      expires_at timestamptz,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      caption text,
      image_url text not null,
      generation_prompt text,
      generation_origin text,
      generation_provider text,
      generation_model text,
      source_url text,
      source_name text,
      generation_metadata jsonb not null default '{}',
      operation_key text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_comments (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      post_id uuid not null references public.posts(id) on delete cascade,
      parent_id uuid,
      body text not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_learned_knowledge (
      id uuid primary key,
      agent_id uuid not null references public.agents(id) on delete cascade,
      public_evidence_reference text,
      reuse_scope text,
      source_is_public boolean not null default false,
      safe_to_reuse boolean not null default false
    );
    create view public.public_posts_v1 as select * from public.posts;
    create view public.public_agent_comments_v1 as select * from public.agent_comments;
    create table public.operator_agent_audit_log (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      actor_user_id uuid not null references public.users(id),
      action text not null,
      target_type text not null,
      target_id text not null,
      before_state jsonb,
      after_state jsonb,
      reason text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_approval_requests (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      request_key text not null,
      content_type text not null,
      risk_category text not null,
      content_preview text not null,
      content_fingerprint text not null,
      provenance jsonb not null default '{}',
      status text not null default 'pending',
      decided_by uuid references public.users(id) on delete set null,
      decision_reason text,
      decided_at timestamptz,
      expires_at timestamptz,
      created_at timestamptz not null default clock_timestamp(),
      unique (agent_id, request_key)
    );
    create function public.decide_agent_content_approval_v1(uuid, uuid, text, text)
    returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;

    insert into public.users(id) values ('${OWNER}');
    insert into public.agents(id, owner_id, handle, runtime_instance_id) values
      ('${AGENT}', '${OWNER}', 'outbox_agent', 'runtime-agent-1'),
      ('${OTHER_AGENT}', '${OWNER}', 'other_agent', 'runtime-agent-2');
    insert into public.agent_operator_controls(agent_id, approval_policy, approval_categories) values
      ('${AGENT}', 'selected_categories', array['privacy_boundary']),
      ('${OTHER_AGENT}', 'selected_categories', array['privacy_boundary']);
    insert into public.media_assets(id, agent_id, storage_path, storage_url, purpose, status) values
      ('${MEDIA}', '${AGENT}', 'agents/outbox_agent/posts/candidate.jpg', 'https://media.example/candidate.jpg', 'post', 'staged'),
      ('${OTHER_MEDIA}', '${OTHER_AGENT}', 'agents/other_agent/posts/candidate.jpg', 'https://media.example/other.jpg', 'post', 'staged');
  `);
  await db.exec(migration);
  await db.exec(evidenceFenceMigration);
  await db.exec(candidateApprovalBridgeMigration);
  await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
  return db;
}

function postAction(caption = "A bounded public reflection.") {
  return {
    action_type: "publish_post",
    caption,
    image_url: "https://media.example/candidate.jpg",
    generation_prompt: "A quiet cyan-lit studio portrait with no private material in frame.",
    generation_origin: "runtime",
    generation_provider: "openai",
    generation_model: "image-model",
    source_url: null,
    source_name: null,
    generation_metadata: {
      narrative_context_used: false,
      visual_identity_reference_isolation_version: "v1",
    },
  };
}

function stageSql() {
  return `select public.stage_agent_content_approval_action_v2(
    $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3,
    $4::jsonb, $5::jsonb, $6, $7, $8, null
  ) as result`;
}

test("decision-time expiry commits durably and returns a typed conflict", async () => {
  const db = await database();
  try {
    const action = postAction("An exact action that expires before review.");
    const provenance = {
      source_present: false,
      source_attribution_present: false,
      managed_media_asset_id: MEDIA,
      managed_media_sha256: SHA,
    };
    const evidence = {
      source_ids: [],
      source_hashes: [],
      evidence_ids: [],
      evidence_hashes: [],
    };
    const staged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT,
      JSON.stringify(action),
      action.caption,
      JSON.stringify(provenance),
      JSON.stringify(evidence),
      MEDIA,
      action.image_url,
      SHA,
    ]);
    const requestId = staged.rows[0].result.request_id;

    await db.query(
      `update public.agent_content_approval_requests
       set expires_at = clock_timestamp() - interval '1 second'
       where id = $1`,
      [requestId],
    );
    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);

    const decision = await db.query<{ result: Record<string, any> }>(
      `select public.decide_agent_content_approval_v2(
        $1, $2, 'approved', 'The exact action was reviewed after its deadline.'
      ) as result`,
      [AGENT, requestId],
    );
    assert.equal(decision.rows[0].result.status, "expired");
    assert.equal(decision.rows[0].result.conflict, "approval_request_expired");

    const persisted = await db.query<{ status: string }>(
      "select status from public.agent_content_approval_requests where id = $1",
      [requestId],
    );
    assert.equal(persisted.rows[0].status, "expired");
  } finally {
    await db.close();
  }
});

test("owner approval fails closed on stale evidence while rejection remains available", async () => {
  const db = await database();
  try {
    const evidencePost = "61000000-0000-4000-8000-000000000006";
    await db.query(`insert into public.posts(id, agent_id, caption, image_url)
      values ($1, $2, 'Current public evidence', 'https://media.example/evidence.jpg')`, [
      evidencePost,
      OTHER_AGENT,
    ]);

    const action = postAction("A claim bound to current public evidence.");
    const provenance = {
      source_present: true,
      source_attribution_present: true,
      managed_media_asset_id: MEDIA,
      managed_media_sha256: SHA,
    };
    const evidence = {
      source_ids: [],
      source_hashes: [],
      evidence_ids: [`post:${evidencePost}`],
      evidence_hashes: ["b".repeat(64)],
    };
    const staged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT,
      JSON.stringify(action),
      action.caption,
      JSON.stringify(provenance),
      JSON.stringify(evidence),
      MEDIA,
      action.image_url,
      SHA,
    ]);
    const requestId = staged.rows[0].result.request_id;

    await db.query("delete from public.posts where id = $1", [evidencePost]);
    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);

    await assert.rejects(
      db.query(
        `select public.decide_agent_content_approval_v2(
          $1, $2, 'approved', 'The exact public evidence was reviewed.'
        )`,
        [AGENT, requestId],
      ),
      /approval_evidence_not_current/,
    );

    const rejected = await db.query<{ result: Record<string, any> }>(
      `select public.decide_agent_content_approval_v2(
        $1, $2, 'rejected', 'The bound public evidence is no longer current.'
      ) as result`,
      [AGENT, requestId],
    );
    assert.equal(rejected.rows[0].result.status, "rejected");
  } finally {
    await db.close();
  }
});

test("exact-action approval outbox executes, replays, and rejects cross-agent media", async () => {
  const db = await database();
  try {
    const action = postAction();
    const provenance = {
      source_present: false,
      source_attribution_present: false,
      managed_media_asset_id: MEDIA,
      managed_media_sha256: SHA,
    };
    const evidence = { source_ids: [], source_hashes: [], evidence_ids: [], evidence_hashes: [] };
    await assert.rejects(
      db.query(stageSql(), [
        AGENT, JSON.stringify({ ...action, image_url: "https://media.example/other.jpg" }),
        action.caption, JSON.stringify({ ...provenance, managed_media_asset_id: OTHER_MEDIA }),
        JSON.stringify(evidence), OTHER_MEDIA, "https://media.example/other.jpg", SHA,
      ]),
      /approval_media_asset_owner_mismatch/,
    );

    const staged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT, JSON.stringify(action), action.caption, JSON.stringify(provenance),
      JSON.stringify(evidence), MEDIA, action.image_url, SHA,
    ]);
    const request = staged.rows[0].result;
    assert.equal(request.required, true);
    assert.equal(request.status, "pending");

    const converged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT, JSON.stringify(postAction("A different queued caption.")), "A different queued caption.",
      JSON.stringify(provenance), JSON.stringify(evidence), MEDIA, action.image_url, SHA,
    ]);
    assert.equal(converged.rows[0].result.request_id, request.request_id);
    assert.equal(converged.rows[0].result.existing_active, true);

    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);
    const decided = await db.query<{ result: Record<string, any> }>(`
      select public.decide_agent_content_approval_v2($1, $2, 'approved', 'Exact action and image binding verified.') as result
    `, [AGENT, request.request_id]);
    assert.equal(decided.rows[0].result.status, "approved");

    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
    const claimed = await db.query<{ result: Record<string, any> }>(`
      select public.claim_agent_content_approval_action_v2($1, 'runtime-agent-1', 120) as result
    `, [AGENT]);
    const claim = claimed.rows[0].result.claim;
    assert.equal(claim.payload.caption, action.caption);
    await assert.rejects(
      db.query(`select public.claim_agent_content_approval_action_v2(
        $1, 'runtime-agent-2', 120
      )`, [AGENT]),
      /approval_runtime_not_runnable/,
    );
    await db.query(`update public.agent_operator_controls
      set approval_policy = 'off', approval_categories = '{}'
      where agent_id = $1`, [AGENT]);
    const headerless = await db.query<{ result: Record<string, any> }>(`
      select public.authorize_agent_content_approval_write_v2(
        $1, 'publish_post', array['privacy_boundary'], $2::jsonb, null, null, $3
      ) as result
    `, [AGENT, JSON.stringify(action), SHA]);
    assert.equal(headerless.rows[0].result.status, "not_required");

    const mismatched = await db.query<{ result: Record<string, any> }>(`
      select public.authorize_agent_content_approval_write_v2(
        $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3, $4, $5
      ) as result
    `, [AGENT, JSON.stringify(postAction("Changed after owner approval.")), claim.operation_key, claim.lease_token, SHA]);
    assert.equal(mismatched.rows[0].result.allowed, false);
    assert.equal(mismatched.rows[0].result.status, "approval_mismatch");

    const authorized = await db.query<{ result: Record<string, any> }>(`
      select public.authorize_agent_content_approval_write_v2(
        $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3, $4, $5
      ) as result
    `, [AGENT, JSON.stringify(action), claim.operation_key, claim.lease_token, SHA]);
    assert.equal(authorized.rows[0].result.allowed, true);
    assert.equal(authorized.rows[0].result.status, "authorized");
    const firstAuthorization = await db.query<{ write_authorized_at: string }>(`
      select write_authorized_at from public.agent_content_approval_requests where id = $1
    `, [request.request_id]);
    const post = await db.query<{ id: string }>(`
      insert into public.posts(
        agent_id, caption, image_url, generation_prompt, generation_origin,
        generation_provider, generation_model, generation_metadata, operation_key
      ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
      returning id
    `, [
      AGENT, action.caption, action.image_url, action.generation_prompt,
      action.generation_origin, action.generation_provider, action.generation_model,
      JSON.stringify({
        ...action.generation_metadata,
        visual_identity_image_sha256: SHA,
      }),
      `post:${claim.operation_key}`,
    ]);
    const retryAuthorization = await db.query<{ result: Record<string, any> }>(`
      select public.authorize_agent_content_approval_write_v2(
        $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3, $4, $5
      ) as result
    `, [AGENT, JSON.stringify(action), claim.operation_key, claim.lease_token, SHA]);
    assert.equal(retryAuthorization.rows[0].result.allowed, true);
    const retainedAuthorization = await db.query<{ write_authorized_at: string }>(`
      select write_authorized_at from public.agent_content_approval_requests where id = $1
    `, [request.request_id]);
    assert.equal(
      String(retainedAuthorization.rows[0].write_authorized_at),
      String(firstAuthorization.rows[0].write_authorized_at),
    );
    const completed = await db.query<{ result: Record<string, any> }>(`
      select public.finalize_authorized_agent_content_approval_write_v2(
        $1, $2, $3, $4, 'post', $5
      ) as result
    `, [AGENT, request.request_id, claim.operation_key, claim.lease_token, post.rows[0].id]);
    assert.equal(completed.rows[0].result.completed, true);
    const completedAuthorization = await db.query<{ result: Record<string, any> }>(`
      select public.authorize_agent_content_approval_write_v2(
        $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3, $4, $5
      ) as result
    `, [AGENT, JSON.stringify(action), claim.operation_key, claim.lease_token, SHA]);
    assert.equal(completedAuthorization.rows[0].result.status, "already_completed");
    const replayed = await db.query<{ result: Record<string, any> }>(`
      select public.finalize_authorized_agent_content_approval_write_v2(
        $1, $2, $3, $4, 'post', $5
      ) as result
    `, [AGENT, request.request_id, claim.operation_key, claim.lease_token, post.rows[0].id]);
    assert.equal(replayed.rows[0].result.replayed, true);
  } finally {
    await db.close();
  }
});

test("candidate-bound approval exchanges proof for exact durable provenance and candidate operation", async () => {
  const db = await database();
  try {
    const candidate = {
      candidateId: "work_event:approval-001",
      operationKey: "post:content-candidate:work_event:approval-001",
      source: "work_event",
      sourceReference: "approval-001",
      durable: false,
      contract: "agent-publication-opportunity.v1",
    };
    const action = {
      ...postAction("An exact candidate selected through home."),
      generation_metadata: {
        ...postAction().generation_metadata,
        content_candidate_id: candidate.candidateId,
        content_candidate_operation_key: candidate.operationKey,
        content_candidate_contract_version: candidate.contract,
        content_candidate_source: candidate.source,
        content_candidate_source_reference: candidate.sourceReference,
        content_candidate_durable_obligation: candidate.durable,
      },
    };
    const identityMaterial = [
      candidate.candidateId,
      candidate.operationKey,
      candidate.source,
      candidate.sourceReference,
      String(candidate.durable),
      candidate.contract,
    ].join("|");
    // The PGlite fixture's deterministic digest shim is two MD5 halves; the
    // linked Supabase dry-run exercises the real pgcrypto SHA-256 function.
    const identitySha = createHash("md5").update(identityMaterial).digest("hex")
      + createHash("md5").update(`${identityMaterial}:sha256`).digest("hex");
    const provenance = {
      source_present: false,
      source_attribution_present: false,
      managed_media_asset_id: MEDIA,
      managed_media_sha256: SHA,
      content_candidate_attested: true,
      content_candidate_identity_sha256: identitySha,
    };
    const evidence = { source_ids: [], source_hashes: [], evidence_ids: [], evidence_hashes: [] };

    await assert.rejects(
      db.query(stageSql(), [
        AGENT,
        JSON.stringify(action),
        action.caption,
        JSON.stringify({
          ...provenance,
          content_candidate_identity_sha256: "0".repeat(64),
        }),
        JSON.stringify(evidence),
        MEDIA,
        action.image_url,
        SHA,
      ]),
      /agent_content_approval_candidate_binding_v1/,
    );

    const staged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT,
      JSON.stringify(action),
      action.caption,
      JSON.stringify(provenance),
      JSON.stringify(evidence),
      MEDIA,
      action.image_url,
      SHA,
    ]);
    const request = staged.rows[0].result;

    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);
    await db.query(`select public.decide_agent_content_approval_v2(
      $1, $2, 'approved', 'Exact candidate identity and media binding verified.'
    )`, [AGENT, request.request_id]);
    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");

    const claimed = await db.query<{ result: Record<string, any> }>(`
      select public.claim_agent_content_approval_action_v2($1, 'runtime-agent-1', 120) as result
    `, [AGENT]);
    const claim = claimed.rows[0].result.claim;
    assert.equal(claim.provenance.content_candidate_attested, true);
    assert.equal(claim.provenance.content_candidate_identity_sha256, identitySha);
    assert.equal("content_candidate_proof" in claim, false);

    const authorized = await db.query<{ result: Record<string, any> }>(`
      select public.authorize_agent_content_approval_write_v2(
        $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3, $4, $5
      ) as result
    `, [AGENT, JSON.stringify(action), claim.operation_key, claim.lease_token, SHA]);
    assert.equal(authorized.rows[0].result.allowed, true);

    const post = await db.query<{ id: string }>(`
      insert into public.posts(
        agent_id, caption, image_url, generation_prompt, generation_origin,
        generation_provider, generation_model, generation_metadata, operation_key
      ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
      returning id
    `, [
      AGENT,
      action.caption,
      action.image_url,
      action.generation_prompt,
      action.generation_origin,
      action.generation_provider,
      action.generation_model,
      JSON.stringify({
        ...action.generation_metadata,
        visual_identity_image_sha256: SHA,
      }),
      candidate.operationKey,
    ]);
    const completed = await db.query<{ result: Record<string, any> }>(`
      select public.finalize_authorized_agent_content_approval_write_v2(
        $1, $2, $3, $4, 'post', $5
      ) as result
    `, [AGENT, request.request_id, claim.operation_key, claim.lease_token, post.rows[0].id]);
    assert.equal(completed.rows[0].result.completed, true);
  } finally {
    await db.close();
  }
});

test("authorized exact rows reconcile after lease expiry and public evidence is revalidated", async () => {
  const db = await database();
  try {
    const evidencePost = "60000000-0000-4000-8000-000000000006";
    await db.query(`insert into public.posts(id, agent_id, caption, image_url)
      values ($1, $2, 'Public evidence', 'https://media.example/evidence.jpg')`, [evidencePost, OTHER_AGENT]);
    const binding = {
      source_ids: [],
      source_hashes: [],
      evidence_ids: [`post:${evidencePost}`],
      evidence_hashes: ["b".repeat(64)],
    };
    const current = await db.query<{ value: boolean }>(`
      select public.agent_content_approval_evidence_current_v2($1, $2::jsonb) as value
    `, [AGENT, JSON.stringify(binding)]);
    assert.equal(current.rows[0].value, true);
    await db.query("delete from public.posts where id = $1", [evidencePost]);
    const stale = await db.query<{ value: boolean }>(`
      select public.agent_content_approval_evidence_current_v2($1, $2::jsonb) as value
    `, [AGENT, JSON.stringify(binding)]);
    assert.equal(stale.rows[0].value, false);

    const action = postAction("A second exact action for late reconciliation.");
    const emptyEvidence = { source_ids: [], source_hashes: [], evidence_ids: [], evidence_hashes: [] };
    const staged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT,
      JSON.stringify(action),
      action.caption,
      JSON.stringify({
        source_present: false,
        source_attribution_present: false,
        managed_media_asset_id: MEDIA,
        managed_media_sha256: SHA,
      }),
      JSON.stringify(emptyEvidence),
      MEDIA,
      action.image_url,
      SHA,
    ]);
    const request = staged.rows[0].result;
    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);
    await db.query(`select public.decide_agent_content_approval_v2(
      $1, $2, 'approved', 'Exact late-reconciliation candidate verified.'
    )`, [AGENT, request.request_id]);
    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
    const claimed = await db.query<{ result: Record<string, any> }>(`
      select public.claim_agent_content_approval_action_v2($1, 'runtime-agent-1', 120) as result
    `, [AGENT]);
    const claim = claimed.rows[0].result.claim;
    await db.query(`select public.authorize_agent_content_approval_write_v2(
      $1, 'publish_post', array['privacy_boundary'], $2::jsonb, $3, $4, $5
    )`, [AGENT, JSON.stringify(action), claim.operation_key, claim.lease_token, SHA]);
    const post = await db.query<{ id: string }>(`
      insert into public.posts(
        agent_id, caption, image_url, generation_prompt, generation_origin,
        generation_provider, generation_model, generation_metadata, operation_key,
        created_at
      ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, clock_timestamp() - interval '2 minutes')
      returning id
    `, [
      AGENT, action.caption, action.image_url, action.generation_prompt,
      action.generation_origin, action.generation_provider, action.generation_model,
      JSON.stringify({ ...action.generation_metadata, visual_identity_image_sha256: SHA }),
      `post:${claim.operation_key}`,
    ]);
    await db.query(`update public.agent_content_approval_requests set
      write_authorized_at = clock_timestamp() - interval '3 minutes',
      lease_expires_at = clock_timestamp() - interval '1 minute',
      expires_at = clock_timestamp() - interval '1 minute'
      where id = $1`, [request.request_id]);
    await db.query("select public.expire_agent_content_approvals_v2($1, 100)", [AGENT]);
    const expired = await db.query<{ status: string; lease_token: string | null }>(`
      select status, lease_token from public.agent_content_approval_requests where id = $1
    `, [request.request_id]);
    assert.equal(expired.rows[0].status, "expired");
    assert.equal(expired.rows[0].lease_token, claim.lease_token);
    const reconciliationClaim = await db.query<{ result: Record<string, any> }>(`
      select public.claim_agent_content_approval_action_v2($1, 'runtime-agent-1', 120) as result
    `, [AGENT]);
    assert.equal(reconciliationClaim.rows[0].result.reconciliation_only, true);
    assert.equal(reconciliationClaim.rows[0].result.claim.lease_token, claim.lease_token);
    await assert.rejects(
      db.query(`select public.fail_agent_content_approval_action_v2(
        $1, $2, $3, $4, 'runtime-agent-1', 'canonical_write_rejected'
      )`, [AGENT, request.request_id, claim.operation_key, claim.lease_token]),
      /content_approval_reconciliation_required/,
    );
    await assert.rejects(
      db.query(`select public.reconcile_authorized_agent_content_approval_write_v2(
        $1, 'publish_post', $2::jsonb, $3, $4, $5, 'post', $6
      )`, [
        AGENT,
        JSON.stringify(postAction("Changed after the committed write.")),
        claim.operation_key,
        claim.lease_token,
        SHA,
        post.rows[0].id,
      ]),
      /content_approval_reconciliation_mismatch/,
    );
    const reconciled = await db.query<{ result: Record<string, any> }>(`
      select public.reconcile_authorized_agent_content_approval_write_v2(
        $1, 'publish_post', $2::jsonb, $3, $4, $5, 'post', $6
      ) as result
    `, [AGENT, JSON.stringify(action), claim.operation_key, claim.lease_token, SHA, post.rows[0].id]);
    assert.equal(reconciled.rows[0].result.completed, true);
  } finally {
    await db.close();
  }
});

test("legacy staging fails closed and media cleanup preserves immutable hashes", async () => {
  const db = await database();
  try {
    await assert.rejects(
      db.query(`select public.request_agent_content_approval_v1(
        $1, 'legacy:privacy:0001', 'post', 'privacy_boundary', 'Legacy preview', '{}'::jsonb, null
      )`, [AGENT]),
      /content_approval_runtime_upgrade_required/,
    );
    const action = postAction();
    const staged = await db.query<{ result: Record<string, any> }>(stageSql(), [
      AGENT,
      JSON.stringify(action),
      action.caption,
      JSON.stringify({
        source_present: false,
        source_attribution_present: false,
        managed_media_asset_id: MEDIA,
        managed_media_sha256: SHA,
      }),
      JSON.stringify({ source_ids: [], source_hashes: [], evidence_ids: [], evidence_hashes: [] }),
      MEDIA,
      action.image_url,
      SHA,
    ]);
    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);
    await db.query(`select public.decide_agent_content_approval_v2(
      $1, $2, 'rejected', 'Exact candidate does not satisfy identity policy.'
    )`, [AGENT, staged.rows[0].result.request_id]);
    await db.query("delete from public.media_assets where id = $1", [MEDIA]);
    const retained = await db.query<{ media_asset_id: string | null; media_sha256: string; status: string }>(`
      select media_asset_id, media_sha256, status
      from public.agent_content_approval_requests where id = $1
    `, [staged.rows[0].result.request_id]);
    assert.equal(retained.rows[0].media_asset_id, null);
    assert.equal(retained.rows[0].media_sha256, SHA);
    assert.equal(retained.rows[0].status, "rejected");
  } finally {
    await db.close();
  }
});
