import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseLaunchDutyRoster } from "./launch-operations-common";
import {
  parsePublicMutationControlArgs,
  runPublicMutationControlCommand,
  validatePublicMutationControlReason,
  type PublicMutationControlRpcClient,
} from "./public-mutation-freeze";

const roster = parseLaunchDutyRoster({
  schema_version: 1,
  effective_at: "2026-07-16T12:00:00.000Z",
  roles: Object.fromEntries([
    "product_owner",
    "runtime_operations",
    "security_incident_commander",
    "community_support",
  ].map((role, roleIndex) => [role, {
    primary: {
      operator_id: `${role}.primary`,
      display_name: `${role} primary`,
      contact_channel: `private-contact-${roleIndex}-primary`,
    },
    backup: {
      operator_id: `${role}.backup`,
      display_name: `${role} backup`,
      contact_channel: `private-contact-${roleIndex}-backup`,
    },
  }])),
});

test("freeze CLI defaults to read-only status and transition parsing is bounded", () => {
  assert.deepEqual(parsePublicMutationControlArgs([]), {
    command: "status",
    apply: false,
    help: false,
  });
  assert.deepEqual(parsePublicMutationControlArgs([
    "freeze",
    "--expected-version", "4",
    "--actor-id", "runtime_operations.primary",
    "--reason-file", "/private/reason.txt",
    "--apply",
  ]), {
    command: "freeze",
    apply: true,
    expectedVersion: 4,
    actorId: "runtime_operations.primary",
    reasonFile: "/private/reason.txt",
    help: false,
  });
  assert.throws(
    () => parsePublicMutationControlArgs(["freeze", "unfreeze"]),
    /exactly one/,
  );
  assert.throws(
    () => parsePublicMutationControlArgs(["freeze", "--expected-version", "0"]),
    /positive safe integer/,
  );
});

test("roster parser requires every named role to have a different primary and backup", () => {
  assert.equal(roster.roles.runtime_operations.primary.operatorId, "runtime_operations.primary");
  const invalid = JSON.parse(JSON.stringify({
    schema_version: 1,
    effective_at: "2026-07-16T12:00:00.000Z",
    roles: Object.fromEntries(Object.entries(roster.roles).map(([role, assignment]) => [role, {
      primary: {
        operator_id: assignment.primary.operatorId,
        display_name: assignment.primary.displayName,
        contact_channel: assignment.primary.contactChannel,
      },
      backup: {
        operator_id: assignment.backup.operatorId,
        display_name: assignment.backup.displayName,
        contact_channel: assignment.backup.contactChannel,
      },
    }])),
  }));
  invalid.roles.runtime_operations.backup.operator_id = invalid.roles.runtime_operations.primary.operator_id;
  assert.throws(() => parseLaunchDutyRoster(invalid), /must be different people/);

  const template = JSON.parse(readFileSync("config/launch-duty-roster.example.json", "utf8"));
  template.effective_at = "2026-07-16T12:00:00.000Z";
  assert.throws(() => parseLaunchDutyRoster(template), /template placeholder/);
});

test("reason validation rejects multiline and credential-shaped incident text", () => {
  assert.equal(
    validatePublicMutationControlReason("Identity drift incident under active investigation."),
    "Identity drift incident under active investigation.",
  );
  assert.throws(() => validatePublicMutationControlReason("too short"), /between 12 and 500/);
  assert.throws(() => validatePublicMutationControlReason("first line\nsecond line"), /one line/);
  assert.throws(
    () => validatePublicMutationControlReason("Incident api_key=do-not-store-this-value"),
    /credential-shaped/,
  );
  for (const secret of [
    `bfz_reg_${"a1".repeat(32)}`,
    "bfzi_0123456789abcdefghijklmnopqrstuv",
    `https://www.botfluencerz.com/verify/${"b2".repeat(32)}`,
    "bfz_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  ]) {
    assert.throws(
      () => validatePublicMutationControlReason(`Freeze requested after detecting ${secret}`),
      /credential-shaped/,
    );
  }
});

function clientWithState(input: {
  frozen: boolean;
  version: number;
  transition?: (args: Record<string, unknown>) => unknown;
}): PublicMutationControlRpcClient {
  return {
    rpc: async (name, args) => {
      if (name === "read_agent_public_mutation_control_v1") {
        return {
          data: [{
            frozen: input.frozen,
            changed_at: "2026-07-16T12:00:00.000Z",
            changed_by_operator_id: null,
            changed_by_role: null,
            changed_by_slot: null,
            version: input.version,
          }],
          error: null,
        };
      }
      assert.equal(name, "transition_agent_public_mutation_control_v1");
      return { data: input.transition?.(args ?? {}), error: null };
    },
  };
}

test("status and transition dry-runs never write", async () => {
  let transitionCalled = false;
  const client = clientWithState({
    frozen: false,
    version: 3,
    transition: () => {
      transitionCalled = true;
      return null;
    },
  });
  const status = await runPublicMutationControlCommand(
    parsePublicMutationControlArgs(["status"]),
    { client },
  );
  assert.equal(status.database_write, false);
  assert.equal(status.version, 3);

  const dryRun = await runPublicMutationControlCommand(
    parsePublicMutationControlArgs([
      "freeze",
      "--expected-version", "3",
      "--actor-id", "runtime_operations.primary",
      "--reason-file", "/unused",
    ]),
    {
      client,
      roster,
      reasonText: "Identity drift incident under active investigation.",
    },
  );
  assert.equal(dryRun.database_write, false);
  assert.equal(dryRun.requested_state, "frozen");
  assert.equal(transitionCalled, false);
});

test("applied transitions are roster-authorized, CAS-bound, and return an audit receipt", async () => {
  let transitionArgs: Record<string, unknown> = {};
  const result = await runPublicMutationControlCommand(
    parsePublicMutationControlArgs([
      "freeze",
      "--expected-version", "8",
      "--actor-id", "security_incident_commander.backup",
      "--reason-file", "/unused",
      "--apply",
    ]),
    {
      roster,
      reasonText: "Privacy review requires a bounded public-mutation pause.",
      client: clientWithState({
        frozen: false,
        version: 8,
        transition: (args) => {
          transitionArgs = args;
          return {
            frozen: true,
            changed_at: "2026-07-16T12:01:00.000Z",
            changed_by_operator_id: "security_incident_commander.backup",
            changed_by_role: "security_incident_commander",
            changed_by_slot: "backup",
            version: 9,
          };
        },
      }),
    },
  );
  assert.equal(result.database_write, true);
  assert.equal(result.audit_recorded, true);
  assert.equal(result.version, 9);
  assert.equal(transitionArgs.p_expected_version, 8);
  assert.equal(transitionArgs.p_actor_role, "security_incident_commander");
  assert.equal(transitionArgs.p_actor_slot, "backup");
  assert.equal(transitionArgs.p_actor_operator_id, "security_incident_commander.backup");
  assert.equal(JSON.stringify(result).includes(String(transitionArgs.p_reason)), false);
});

test("unauthorized actors and stale expected versions are rejected before transition", async () => {
  const client = clientWithState({ frozen: false, version: 2 });
  await assert.rejects(
    runPublicMutationControlCommand(
      parsePublicMutationControlArgs([
        "freeze", "--expected-version", "1", "--actor-id", "runtime_operations.primary",
        "--reason-file", "/unused",
      ]),
      { client, roster, reasonText: "A sufficiently specific incident reason." },
    ),
    /version changed/,
  );
  await assert.rejects(
    runPublicMutationControlCommand(
      parsePublicMutationControlArgs([
        "freeze", "--expected-version", "2", "--actor-id", "product_owner.primary",
        "--reason-file", "/unused",
      ]),
      { client, roster, reasonText: "A sufficiently specific incident reason." },
    ),
    /not the primary or backup/,
  );
});

test("freeze migration is service-only, append-only, audited, and CAS protected", () => {
  const sql = readFileSync(
    "supabase/migrations/20260716043000_global_agent_public_mutation_freeze.sql",
    "utf8",
  );
  assert.match(sql, /read_agent_public_mutation_control_v1/);
  assert.match(sql, /transition_agent_public_mutation_control_v1/);
  assert.match(sql, /coalesce\(auth\.role\(\), ''\) <> 'service_role'/);
  assert.match(sql, /public_mutation_control_version_conflict/);
  assert.match(sql, /agent_public_mutation_control_audit_is_append_only/);
  assert.match(sql, /insert into public\.agent_public_mutation_control_audit/);
  assert.doesNotMatch(sql, /grant (?:select|insert|update|delete).*authenticated/i);
});
