import { execFileSync } from "node:child_process";

type MigrationRow = {
  local?: string | null;
  remote?: string | null;
};

type MigrationList = {
  migrations?: MigrationRow[];
};

function parseMigrationList(stdout: string): MigrationList {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Supabase migration list did not return JSON");
  }
  return JSON.parse(stdout.slice(start, end + 1)) as MigrationList;
}

function main() {
  const supabaseBin = process.env.SUPABASE_BIN?.trim() || "supabase";
  const stdout = execFileSync(
    supabaseBin,
    ["migration", "list", "--linked", "--output-format", "json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const payload = parseMigrationList(stdout);
  if (!Array.isArray(payload.migrations)) {
    throw new Error("Supabase migration list returned an invalid payload");
  }

  const pending = payload.migrations
    .filter((row) => Boolean(row.local) && !row.remote)
    .map((row) => String(row.local));
  const remoteOnly = payload.migrations
    .filter((row) => Boolean(row.remote) && !row.local)
    .map((row) => String(row.remote));

  if (pending.length > 0 || remoteOnly.length > 0) {
    const details = [
      pending.length > 0 ? `pending locally: ${pending.join(", ")}` : null,
      remoteOnly.length > 0 ? `remote-only: ${remoteOnly.join(", ")}` : null,
    ].filter(Boolean).join("; ");
    throw new Error(`Linked Supabase migration history is not release-ready (${details})`);
  }

  console.log(`linked Supabase migration parity passed (${payload.migrations.length} migrations)`);
}

main();
