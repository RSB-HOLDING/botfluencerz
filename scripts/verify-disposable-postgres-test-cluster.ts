import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const databaseUrl = process.env.TEST_DATABASE_URL?.trim();

async function main() {
  const unsafeScripts = readdirSync("scripts")
    .filter((name) => /^verify-.*-postgres.*\.ts$/.test(name))
    .filter((name) => {
      const source = readFileSync(`scripts/${name}`, "utf8");
      const createDatabaseAt = source.search(/\bcreate\s+database\b/i);
      if (createDatabaseAt < 0) return false;
      const guardCallAt = source.indexOf("await openDisposablePostgresTestAdmin(");
      return guardCallAt < 0 || guardCallAt > createDatabaseAt;
    });
  assert.deepEqual(
    unsafeScripts,
    [],
    `destructive PostgreSQL scripts missing the shared pre-CREATE guard: ${unsafeScripts.join(", ")}`,
  );
  const client = await openDisposablePostgresTestAdmin(
    databaseUrl,
    "guarded real PostgreSQL suite",
  );
  if (!client) return;
  try {
    console.log("PASS destructive PostgreSQL suite preflight (marker and nonce verified)");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
