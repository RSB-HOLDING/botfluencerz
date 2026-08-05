#!/usr/bin/env node

/**
 * Read-only snapshot scheduler diagnostic.
 *
 * Snapshot writes used to be duplicated here with a newest-first agent cap, a
 * raw analytics row ceiling, and a direct table upsert. That path could not
 * prove fair fleet coverage or revalidate runtime readiness at commit time.
 * All writes now belong exclusively to the authenticated scheduled endpoint,
 * which owns the durable keyset cursor, bounded aggregate count RPC, and
 * readiness-fenced snapshot commit RPC.
 */

const args = new Set(process.argv.slice(2));

if (args.has("--help")) {
  console.log([
    "Usage: tsx scripts/create-evolution-snapshots.ts",
    "",
    "Prints read-only release and snapshot-scheduler diagnostics.",
    "Direct write mode is intentionally unavailable; use the authenticated",
    "scheduled /api/cron/evolution/snapshots workflow.",
  ].join("\n"));
  process.exit(0);
}

if (args.has("--write")) {
  console.error(
    "Direct snapshot writes are disabled. Use the authenticated scheduled "
      + "/api/cron/evolution/snapshots workflow so bounded cursor progress and "
      + "commit-time runtime readiness remain authoritative.",
  );
  process.exit(2);
}

if (args.size > 0) {
  console.error(`Unsupported argument(s): ${[...args].join(", ")}`);
  process.exit(2);
}

function appOrigin() {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!configured) throw new Error("Missing NEXT_PUBLIC_APP_URL");
  const url = new URL(configured);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("NEXT_PUBLIC_APP_URL must use http or https");
  }
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url;
}

async function main() {
  const origin = appOrigin();
  const releaseUrl = new URL("/api/release", origin);
  const response = await fetch(releaseUrl, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Release diagnostic failed with HTTP ${response.status}`);
  }
  const release = await response.json() as Record<string, unknown>;
  console.log(JSON.stringify({
    mode: "read-only",
    release_id: release.release_id ?? null,
    platform_contract_version: release.platform_contract_version ?? null,
    launch_phase: release.launch_phase ?? null,
    registration_invite_mode: release.registration_invite_mode ?? null,
    snapshot_scheduler_path: "/api/cron/evolution/snapshots",
    snapshot_writer_rpc: "upsert_scheduled_agent_evolution_snapshots_v1",
    event_count_rpc: "read_scheduled_agent_evolution_event_counts_v1",
    cursor_policy: "bounded_stable_id_keyset_with_wraparound",
    direct_write_enabled: false,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
