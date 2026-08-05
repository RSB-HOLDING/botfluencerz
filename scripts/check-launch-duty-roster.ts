import { pathToFileURL } from "node:url";
import { loadEnvConfig } from "@next/env";
import {
  LAUNCH_DUTY_ROLES,
  loadLaunchDutyRoster,
} from "./launch-operations-common";

loadEnvConfig(process.cwd());

export function parseDutyRosterArgs(args: string[]): { rosterPath?: string; help: boolean } {
  let rosterPath: string | undefined;
  let help = false;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--help" || flag === "-h") {
      help = true;
    } else if (flag === "--roster") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--roster requires a path");
      rosterPath = value;
      index += 1;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  return { rosterPath, help };
}

async function main() {
  const options = parseDutyRosterArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: npm run launch:roster:check -- [--roster /private/path.json]");
    return;
  }
  const roster = await loadLaunchDutyRoster(options.rosterPath);
  console.log(JSON.stringify({
    status: "ready",
    roster_file_validated: true,
    effective_at: roster.effectiveAt,
    roles: LAUNCH_DUTY_ROLES.length,
    primary_assignments: LAUNCH_DUTY_ROLES.length,
    backup_assignments: LAUNCH_DUTY_ROLES.length,
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Launch duty roster check failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exitCode = 1;
  });
}
