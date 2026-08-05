import { loadEnvConfig } from "@next/env";
import { pathToFileURL } from "node:url";
import { createServiceClient } from "../src/lib/api-auth";
import { hasCredentialLeak } from "../src/lib/content-trust";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";
import {
  findLaunchDutyMember,
  loadLaunchDutyRoster,
  readOwnerOnlyTextFile,
  type LaunchDutyRoster,
} from "./launch-operations-common";

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

const AUTHORIZED_FREEZE_ROLES = [
  "runtime_operations",
  "security_incident_commander",
] as const;

export type PublicMutationControlCommand = "status" | "freeze" | "unfreeze";

export type PublicMutationControlOptions = {
  command: PublicMutationControlCommand;
  apply: boolean;
  expectedVersion?: number;
  actorId?: string;
  reasonFile?: string;
  rosterPath?: string;
  help: boolean;
};

export type PublicMutationControlRpcClient = {
  rpc: (
    name: string,
    parameters?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

type ControlState = {
  frozen: boolean;
  changedAt: string;
  changedByRole: string | null;
  changedBySlot: string | null;
  actorAttributed: boolean;
  version: number;
};

type FreezeDependencies = {
  client?: PublicMutationControlRpcClient;
  roster?: LaunchDutyRoster;
  reasonText?: string;
};

function valueAfter(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

export function parsePublicMutationControlArgs(args: string[]): PublicMutationControlOptions {
  const options: PublicMutationControlOptions = {
    command: "status",
    apply: false,
    help: false,
  };
  let commandSeen = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === "status" || token === "freeze" || token === "unfreeze") {
      if (commandSeen) throw new Error("Choose exactly one of status, freeze, or unfreeze");
      options.command = token;
      commandSeen = true;
    } else if (token === "--apply") {
      options.apply = true;
    } else if (token === "--expected-version") {
      const raw = valueAfter(args, index, token);
      if (!/^\d+$/.test(raw) || Number(raw) < 1 || !Number.isSafeInteger(Number(raw))) {
        throw new Error("--expected-version must be a positive safe integer");
      }
      options.expectedVersion = Number(raw);
      index += 1;
    } else if (token === "--actor-id") {
      options.actorId = valueAfter(args, index, token);
      index += 1;
    } else if (token === "--reason-file") {
      options.reasonFile = valueAfter(args, index, token);
      index += 1;
    } else if (token === "--roster") {
      options.rosterPath = valueAfter(args, index, token);
      index += 1;
    } else if (token === "--help" || token === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${token}`);
    }
  }
  return options;
}

export function validatePublicMutationControlReason(value: string): string {
  const reason = value.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\t]/.test(reason)) {
    throw new Error("control transition reason must be one line between 12 and 500 characters");
  }
  if (
    /(api[_ -]?key|secret|token|password)\s*[:=]/i.test(reason)
    || hasCredentialLeak(reason)
  ) {
    throw new Error("control transition reason must not contain credential-shaped text");
  }
  return reason;
}

function parseControlState(data: unknown): ControlState {
  const candidate = Array.isArray(data) ? data[0] : data;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("public-mutation control status is missing");
  }
  const row = candidate as Record<string, unknown>;
  const version = Number(row.version);
  const changedAt = typeof row.changed_at === "string" ? row.changed_at : "";
  if (
    typeof row.frozen !== "boolean"
    || !Number.isSafeInteger(version)
    || version < 1
    || !changedAt
    || Number.isNaN(new Date(changedAt).getTime())
  ) {
    throw new Error("public-mutation control status is malformed");
  }
  return {
    frozen: row.frozen,
    changedAt,
    changedByRole: typeof row.changed_by_role === "string" ? row.changed_by_role : null,
    changedBySlot: typeof row.changed_by_slot === "string" ? row.changed_by_slot : null,
    actorAttributed: typeof row.changed_by_operator_id === "string"
      && row.changed_by_operator_id.length > 0,
    version,
  };
}

async function readControl(client: PublicMutationControlRpcClient): Promise<ControlState> {
  let result: { data: unknown; error: unknown };
  try {
    result = await client.rpc("read_agent_public_mutation_control_v1");
  } catch {
    throw new Error("public-mutation control status is unavailable");
  }
  if (result.error) throw new Error("public-mutation control status is unavailable");
  return parseControlState(result.data);
}

function safeStatus(state: ControlState): Record<string, unknown> {
  return {
    frozen: state.frozen,
    changed_at: state.changedAt,
    changed_by_role: state.changedByRole,
    changed_by_slot: state.changedBySlot,
    actor_attributed: state.actorAttributed,
    version: state.version,
  };
}

export async function runPublicMutationControlCommand(
  options: PublicMutationControlOptions,
  dependencies: FreezeDependencies = {},
): Promise<Record<string, unknown>> {
  const client = dependencies.client
    ?? (createServiceClient() as unknown as PublicMutationControlRpcClient);
  const current = await readControl(client);
  if (options.command === "status") {
    if (
      options.apply
      || options.expectedVersion !== undefined
      || options.actorId
      || options.reasonFile
      || options.rosterPath
    ) {
      throw new Error("status does not accept transition options");
    }
    return { status: "observed", database_write: false, ...safeStatus(current) };
  }

  if (options.expectedVersion === undefined) {
    throw new Error("freeze/unfreeze requires --expected-version from a fresh status read");
  }
  if (options.expectedVersion !== current.version) {
    throw new Error("public-mutation control version changed; read status again");
  }
  if (!options.actorId) throw new Error("freeze/unfreeze requires --actor-id");
  if (!options.reasonFile && dependencies.reasonText === undefined) {
    throw new Error("freeze/unfreeze requires --reason-file");
  }

  const roster = dependencies.roster ?? await loadLaunchDutyRoster(options.rosterPath);
  const assignment = findLaunchDutyMember(
    roster,
    options.actorId,
    AUTHORIZED_FREEZE_ROLES,
  );
  if (!assignment) {
    throw new Error("actor is not the primary or backup for runtime operations or security incident command");
  }

  const reasonSource = dependencies.reasonText === undefined
    ? (await readOwnerOnlyTextFile(options.reasonFile!, {
        label: "public-mutation control reason",
        maximumBytes: 2 * 1024,
      })).text
    : dependencies.reasonText;
  const reason = validatePublicMutationControlReason(reasonSource);
  const targetFrozen = options.command === "freeze";
  if (current.frozen === targetFrozen) {
    throw new Error(`public-mutation control is already ${targetFrozen ? "frozen" : "unfrozen"}`);
  }

  if (!options.apply) {
    return {
      status: "dry-run",
      database_write: false,
      requested_state: targetFrozen ? "frozen" : "unfrozen",
      expected_version: options.expectedVersion,
      actor_role: assignment.role,
      actor_slot: assignment.slot,
      reason_validated: true,
    };
  }

  let transition: { data: unknown; error: unknown };
  try {
    transition = await client.rpc("transition_agent_public_mutation_control_v1", {
      p_frozen: targetFrozen,
      p_expected_version: options.expectedVersion,
      p_actor_operator_id: assignment.member.operatorId,
      p_actor_role: assignment.role,
      p_actor_slot: assignment.slot,
      p_reason: reason,
    });
  } catch {
    throw new Error("public-mutation control transition outcome is unknown; read status before any retry");
  }
  if (transition.error) {
    throw new Error("public-mutation control transition failed; read status before any retry");
  }
  const next = parseControlState(transition.data);
  if (next.frozen !== targetFrozen || next.version !== current.version + 1) {
    throw new Error("public-mutation control transition returned an invalid receipt; read status immediately");
  }
  return {
    status: "applied",
    database_write: true,
    audit_recorded: true,
    ...safeStatus(next),
  };
}

async function main() {
  const options = parsePublicMutationControlArgs(process.argv.slice(2));
  if (options.help) {
    console.log([
      "Usage:",
      "  npm run ops:public-mutations -- status",
      "  npm run ops:public-mutations -- freeze --expected-version N --actor-id ID --reason-file /private/reason.txt [--roster /private/roster.json] [--apply]",
      "  npm run ops:public-mutations -- unfreeze --expected-version N --actor-id ID --reason-file /private/reason.txt [--roster /private/roster.json] [--apply]",
      "",
      "Transitions are dry-run unless --apply is present. Raw reasons and roster names are never printed.",
    ].join("\n"));
    return;
  }
  console.log(JSON.stringify(await runPublicMutationControlCommand(options), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Public-mutation control failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exitCode = 1;
  });
}
