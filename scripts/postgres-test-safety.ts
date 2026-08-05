import assert from "node:assert/strict";

import { Client } from "pg";

const allowDestructive =
  process.env.BOTFLUENCERZ_ALLOW_DESTRUCTIVE_POSTGRES_TESTS === "1";
const requireRealPostgres =
  process.env.BOTFLUENCERZ_REQUIRE_REAL_POSTGRES === "1";
const expectedNonce =
  process.env.BOTFLUENCERZ_DISPOSABLE_POSTGRES_NONCE?.trim();

export async function assertDisposablePostgresTestCluster(client: Client) {
  if (!allowDestructive) {
    throw new Error(
      "refusing destructive PostgreSQL suite without BOTFLUENCERZ_ALLOW_DESTRUCTIVE_POSTGRES_TESTS=1",
    );
  }
  if (
    !expectedNonce
    || !/^botfluencerz-ci-[A-Za-z0-9_-]{16,160}$/.test(expectedNonce)
  ) {
    throw new Error(
      "refusing destructive PostgreSQL suite without a valid BOTFLUENCERZ_DISPOSABLE_POSTGRES_NONCE",
    );
  }

  const relation = await client.query<{ marker: string | null }>(`
    select to_regclass(
      'public.botfluencerz_disposable_postgres_cluster_marker'
    )::text as marker
  `);
  assert.equal(
    relation.rows[0]?.marker,
    "botfluencerz_disposable_postgres_cluster_marker",
    "refusing destructive PostgreSQL suite: disposable marker table is absent",
  );
  const marker = await client.query<{
    nonce: string;
    database_name: string;
    server_major: number;
    current_database_name: string;
    current_server_major: number;
    unexpired: boolean;
  }>(`
    select marker.nonce, marker.database_name, marker.server_major,
      current_database() as current_database_name,
      (current_setting('server_version_num')::integer / 10000)::integer
        as current_server_major,
      marker.expires_at > clock_timestamp() as unexpired
    from public.botfluencerz_disposable_postgres_cluster_marker marker
    where marker.marker_key = 'release-postgres-v1'
  `);
  assert.equal(marker.rows.length, 1, "disposable marker must be singular");
  assert.equal(marker.rows[0].nonce, expectedNonce, "disposable nonce mismatch");
  assert.equal(
    marker.rows[0].database_name,
    marker.rows[0].current_database_name,
    "disposable marker belongs to a different database",
  );
  assert.equal(marker.rows[0].server_major, 17, "marker must attest PostgreSQL 17");
  assert.equal(marker.rows[0].current_server_major, 17, "suite requires PostgreSQL 17");
  assert.equal(marker.rows[0].unexpired, true, "disposable marker expired");
  return marker.rows[0];
}

export async function openDisposablePostgresTestAdmin(
  databaseUrl: string | undefined,
  gateLabel: string,
) {
  if (!databaseUrl) {
    if (requireRealPostgres) {
      throw new Error(
        "BOTFLUENCERZ_REQUIRE_REAL_POSTGRES=1 but TEST_DATABASE_URL is unset",
      );
    }
    console.log(`SKIP ${gateLabel} (TEST_DATABASE_URL is not set)`);
    return null;
  }

  // Validate opt-in syntax before opening even a read-only connection. The
  // database-resident marker is then checked before CREATE/DROP DATABASE.
  if (!allowDestructive) {
    throw new Error(
      "refusing destructive PostgreSQL suite without BOTFLUENCERZ_ALLOW_DESTRUCTIVE_POSTGRES_TESTS=1",
    );
  }
  if (
    !expectedNonce
    || !/^botfluencerz-ci-[A-Za-z0-9_-]{16,160}$/.test(expectedNonce)
  ) {
    throw new Error(
      "refusing destructive PostgreSQL suite without a valid BOTFLUENCERZ_DISPOSABLE_POSTGRES_NONCE",
    );
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await assertDisposablePostgresTestCluster(client);
  } catch (error) {
    await client.end();
    throw error;
  }
  return client;
}
