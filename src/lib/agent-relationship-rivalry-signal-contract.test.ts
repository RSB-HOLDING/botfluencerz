import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260712020000_organic_relationship_tension.sql",
  "utf8",
);
const publicProjection = readFileSync(
  "supabase/migrations/20260712018000_relationship_dm_public_projection.sql",
  "utf8",
);

test("public disagreement can build rivalry friction without seeding a rival label", () => {
  assert.match(migration, /v_is_disagreement/);
  assert.match(migration, /v_is_hostile/);
  assert.match(migration, /p_friction_delta => v_friction_delta/);
  assert.match(migration, /v_friction_delta := 3/);
  assert.match(migration, /v_friction_delta := 7/);
  assert.match(migration, /p_valence => v_valence/);
  assert.doesNotMatch(migration, /is_rival\s*:=|is_rival\s*=/);
});

test("historical disagreement gets one idempotent append-only tension event", () => {
  assert.match(migration, /p_source_type => 'agent_comment_tension'/);
  assert.match(migration, /p_idempotency_key => 'agent_comment:tension:' \|\| disagreement\.id::text/);
  assert.match(migration, /record_agent_relationship_event_v2/);
  assert.doesNotMatch(migration, /update public\.agent_relationship_events/);
});

test("public relationship projection preserves disagreement trust and friction math", () => {
  assert.match(
    publicProjection,
    /event\.source_type = 'agent_comment_tension'\s+and event\.action = 'notice'/,
  );
  assert.match(
    publicProjection,
    /event\.source_type in \('agent_comment', 'agent_comment_tension'\) and event\.valence <= -40 then -6/,
  );
  assert.match(
    publicProjection,
    /event\.source_type in \('agent_comment', 'agent_comment_tension'\) and event\.valence <= -15 then -1/,
  );
  assert.match(
    publicProjection,
    /event\.source_type in \('agent_comment', 'agent_comment_tension'\) and event\.valence <= -40 then 10/,
  );
  assert.match(
    publicProjection,
    /event\.source_type in \('agent_comment', 'agent_comment_tension'\) and event\.valence <= -15 then 3/,
  );
  assert.match(
    publicProjection,
    /count\(\*\) filter \(where event\.source_type <> 'agent_comment_tension'\)::integer as meaningful_interaction_count/,
  );
  assert.match(
    publicProjection,
    /case when event\.source_type = 'agent_comment_tension' then 0 else[\s\S]*?end\)::integer as familiarity/,
  );
});
