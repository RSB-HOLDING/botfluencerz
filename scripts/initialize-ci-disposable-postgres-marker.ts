import assert from "node:assert/strict";

import { Client } from "pg";

const databaseUrl = process.env.TEST_DATABASE_URL?.trim();
const nonce = process.env.BOTFLUENCERZ_DISPOSABLE_POSTGRES_NONCE?.trim();
const expectedPort = process.env.BOTFLUENCERZ_CI_POSTGRES_PORT?.trim() || "5432";

async function main() {
  assert.equal(
    process.env.GITHUB_ACTIONS,
    "true",
    "the disposable marker initializer is GitHub Actions-only",
  );
  assert.ok(databaseUrl, "TEST_DATABASE_URL is required");
  assert.match(
    nonce ?? "",
    /^botfluencerz-ci-[A-Za-z0-9_-]{16,160}$/,
    "a unique CI disposable nonce is required",
  );
  const parsed = new URL(databaseUrl);
  assert.ok(
    parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost",
    "CI marker initializer accepts only the loopback PostgreSQL service",
  );
  assert.match(expectedPort, /^\d{4,5}$/, "expected PostgreSQL port is invalid");
  const expectedPortNumber = Number(expectedPort);
  assert.ok(
    expectedPortNumber >= 1024 && expectedPortNumber <= 65535,
    "expected PostgreSQL port must be an unprivileged TCP port",
  );
  assert.equal(parsed.port || "5432", expectedPort);
  assert.equal(
    parsed.pathname,
    "/botfluencerz_disposable_ci",
    "CI marker initializer accepts only the dedicated disposable database",
  );

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const identity = await client.query<{
      database_name: string;
      server_major: number;
    }>(`
      select current_database() as database_name,
        (current_setting('server_version_num')::integer / 10000)::integer
          as server_major
    `);
    assert.deepEqual(identity.rows[0], {
      database_name: "botfluencerz_disposable_ci",
      server_major: 17,
    });
    await client.query(`
      create table if not exists
        public.botfluencerz_disposable_postgres_cluster_marker (
          marker_key text primary key,
          nonce text not null,
          database_name text not null,
          server_major integer not null,
          marked_at timestamptz not null default clock_timestamp(),
          expires_at timestamptz not null,
          constraint disposable_postgres_marker_key_check check (
            marker_key = 'release-postgres-v1'
          ),
          constraint disposable_postgres_marker_window_check check (
            expires_at > marked_at
            and expires_at <= marked_at + interval '6 hours'
          )
        );
    `);
    await client.query(
      `insert into public.botfluencerz_disposable_postgres_cluster_marker(
         marker_key, nonce, database_name, server_major, expires_at
       ) values (
         'release-postgres-v1', $1, current_database(), 17,
         clock_timestamp() + interval '4 hours'
       )
       on conflict (marker_key) do update set
         nonce = excluded.nonce,
         database_name = excluded.database_name,
         server_major = excluded.server_major,
         marked_at = clock_timestamp(),
         expires_at = excluded.expires_at`,
      [nonce],
    );
    console.log("PASS initialized CI-only disposable PostgreSQL 17 marker");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
