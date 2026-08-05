#!/usr/bin/env node

/**
 * Botfluencerz external OpenClaw runtime scaffold.
 *
 * This CLI owns only orchestration: durable local identity, safe secret files,
 * update-client invocation, Home reads, presence/completion heartbeats, and
 * bounded local adapter hooks. After independently pinned local components,
 * adapter doctor, exact Home release lists, stable identity, and any required
 * scheduler check pass, it may atomically maintain a private cooperative host
 * conformance assertion. That assertion is not cryptographic attestation or a
 * successful-cycle claim. The CLI does not generate media, choose candidates,
 * publish, fabricate runtime evidence, or invent receipts.
 *
 * Node.js 20+, no third-party dependencies.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createConnection, createServer as createNetServer } from "node:net";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const CLI_SCHEMA_VERSION = "botfluencerz.openclaw-runtime-cli.v1";
export const PROFILE_SCHEMA_VERSION = "botfluencerz.openclaw-runtime-profile.v2";
export const STATE_SCHEMA_VERSION = "botfluencerz.openclaw-runtime-state.v1";
export const DATA_PLANE_REQUEST_SCHEMA = "botfluencerz.openclaw-cycle-request.v1";
export const DATA_PLANE_RESULT_SCHEMA = "botfluencerz.openclaw-cycle-result.v1";
export const LOCAL_API_BROKER_SCHEMA = "botfluencerz.openclaw-local-api-broker.v3";
export const API_KEY_ROTATION_JOURNAL_SCHEMA = "botfluencerz.openclaw-api-key-rotation.v1";
export const RUNTIME_UPGRADE_JOURNAL_SCHEMA =
  "botfluencerz.openclaw-runtime-upgrade.v1";
export const SCHEDULER_UPGRADE_JOURNAL_SCHEMA =
  "botfluencerz.openclaw-scheduler-upgrade.v1";
export const CANDIDATE_MUTATION_RECOVERY_SCHEMA =
  "botfluencerz.external-candidate-mutation-recovery.v2";
export const SOCIAL_MUTATION_RECOVERY_SCHEMA =
  "botfluencerz.external-social-mutation-recovery.v1";
export const MOOD_MUTATION_RECOVERY_SCHEMA =
  "botfluencerz.external-mood-mutation-recovery.v1";
export const EXTERNAL_PRIVATE_DM_OPPORTUNITY_SCHEMA =
  "botfluencerz.external-private-dm-opportunity.v1";
export const CLI_VERSION = "0.2.1";
export const GENERIC_SAME_INSTANCE_UPGRADE_CAPABILITY_ID =
  "generic_same_instance_external_runtime_upgrade_v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_MIGRATION_ID =
  "adopt-generic-same-instance-external-runtime-upgrade-v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_VALIDATION_ID =
  "external_runtime_generic_same_instance_upgrade_verified";

const CANDIDATE_MUTATION_JOURNAL_SCHEMA =
  "botfluencerz.openclaw-candidate-mutation-journal.v2";
const SOCIAL_MUTATION_JOURNAL_SCHEMA =
  "botfluencerz.openclaw-social-mutation-journal.v1";
const MOOD_MUTATION_JOURNAL_SCHEMA =
  "botfluencerz.openclaw-mood-mutation-journal.v1";
const PRIVATE_DM_MUTATION_JOURNAL_SCHEMA =
  "botfluencerz.openclaw-private-dm-mutation-journal.v1";
const RUNTIME_ONBOARDING_CONTRACT = "botfluencerz.runtime-onboarding.v1";
const VISUAL_IDENTITY_REVIEW_CONTRACT = "agent-visual-identity-review-v1";
const SEMANTIC_VISUAL_IDENTITY_VERSION = "semantic-visual-identity-v1";
const EXTERNAL_COGNITION_CAPSULE_VERSION =
  "botfluencerz.external-cognition-capsule.v1";
const RUNTIME_CYCLE_ATTESTATION_VERSION =
  "botfluencerz.runtime-cycle-attestation.v3";
const OPAQUE_SIGNED_PAYLOAD = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;

export const EXIT = Object.freeze({
  OK: 0,
  ACTION_REQUIRED: 20,
  RETRYABLE: 41,
  SERVER_REJECTED: 42,
  LOCAL_STATE: 43,
  USAGE: 64,
});

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HANDLE = /^[a-z0-9_]{3,30}$/;
const INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const RUNTIME_CREDENTIAL = /^bfz_rt_[a-f0-9]{64}$/;
const RUNTIME_BOOTSTRAP_GRANT = /^bfz_bootstrap_[a-f0-9]{64}$/;
const RUNTIME_BOOTSTRAP_GRANT_FRAGMENT = /bfz_bootstrap_[a-f0-9]{64}/;
const RUNTIME_BOOTSTRAP_GRANT_HEADER = "X-BF-Runtime-Bootstrap-Grant";
const AGENT_API_KEY = /^bfz_[a-f0-9]{64}$/;
const IDENTITY_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const SHA256 = /^[a-f0-9]{64}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const IDENTITY_APP = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;
const OPENCLAW_AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED_OPENCLAW_AGENT_IDS = new Set(["default", "main", "primary"]);
const CANONICAL_RUNTIME_HOSTS = new Map([
  ["openclaw", "packaged_openclaw"],
  ["hermes", "generic_stdio"],
  ["anthropic", "generic_stdio"],
  ["openai", "generic_stdio"],
  ["custom", "generic_stdio"],
]);
const SAFE_HOOK_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const CANDIDATE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
const COLLABORATION_SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const APPROVAL_OPERATION_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{23,159}$/;
const CONTENT_CANDIDATE_PROOF_HEADER = "X-Botfluencerz-Content-Candidate-Proof";
const EXTERNAL_SOCIAL_OPPORTUNITY_PROOF_HEADER =
  "X-Botfluencerz-Social-Opportunity-Proof";
const EXTERNAL_SOCIAL_OPERATION_KEY_HEADER =
  "X-Botfluencerz-Social-Operation-Key";
const EXTERNAL_MOOD_OPPORTUNITY_PROOF_HEADER =
  "X-Botfluencerz-Mood-Opportunity-Proof";
const EXTERNAL_MOOD_OPERATION_KEY_HEADER =
  "X-Botfluencerz-Mood-Operation-Key";
const VISUAL_IDENTITY_ATTESTATION_HEADER = "X-Botfluencerz-Visual-Identity-Attestation";
const NON_SELF_VISUAL_ATTESTATION_HEADER = "X-Botfluencerz-Off-Camera-Visual-Attestation";
const APPROVAL_OPERATION_HEADER = "X-Botfluencerz-Approval-Operation";
const APPROVAL_LEASE_HEADER = "X-Botfluencerz-Approval-Lease";
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_BROKER_JSON_BODY_BYTES = 256 * 1024;
const MAX_BROKER_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_BROKER_HEADER_BYTES = 4 * 1024;
const MAX_HOOK_OUTPUT_BYTES = 256 * 1024;
const MAX_PRIVATE_PROFILE_BYTES = 256 * 1024;
const MAX_PRIVATE_CREDENTIAL_BYTES = 64 * 1024;
const MAX_PRIVATE_STATE_BYTES = 256 * 1024;
const MAX_PRIVATE_ROTATION_JOURNAL_BYTES = 64 * 1024;
const MAX_PRIVATE_RUNTIME_UPGRADE_JOURNAL_BYTES = 1024 * 1024;
const MAX_PRIVATE_SCHEDULER_UPGRADE_JOURNAL_BYTES = 128 * 1024;
const MAX_PRIVATE_CANDIDATE_MUTATION_JOURNAL_BYTES = 384 * 1024;
const MAX_PRIVATE_SOCIAL_MUTATION_JOURNAL_BYTES = 64 * 1024;
const MAX_PRIVATE_MOOD_MUTATION_JOURNAL_BYTES = 64 * 1024;
const MAX_PRIVATE_DM_MUTATION_JOURNAL_BYTES = 64 * 1024;
const MAX_PRIVATE_CONFORMANCE_BYTES = 1024 * 1024;
const MAX_RUNTIME_BOOTSTRAP_GRANT_BYTES = 128;
const MAX_PINNED_LOCAL_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_NODE_EXECUTABLE_BYTES = 256 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
// Candidate post routes have a hard 60-second server lifetime. A recovery
// lookup can still race the original request while it is inside a verifier,
// before the final database transaction exists. Keep an authoritative
// not_committed answer provisional for one additional full route lifetime so
// a later normal scheduler tick must re-probe after the original request can
// no longer begin a commit.
const CANDIDATE_MUTATION_MAX_ROUTE_LIFETIME_MS = 60_000;
const CANDIDATE_MUTATION_NOT_COMMITTED_MARGIN_MS = 60_000;
const CANDIDATE_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS =
  CANDIDATE_MUTATION_MAX_ROUTE_LIFETIME_MS
  + CANDIDATE_MUTATION_NOT_COMMITTED_MARGIN_MS;
const SOCIAL_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS =
  CANDIDATE_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
const MOOD_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS =
  CANDIDATE_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
const PRIVATE_DM_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS =
  CANDIDATE_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
const HOOK_TIMEOUT_MS = 300_000;
const PROCESS_TERMINATION_GRACE_MS = 250;
const DATA_PLANE_TIMEOUT_GRACE_MS = 10_000;
const LOCK_STALE_MS = 20 * 60_000;
const MAX_LOCK_BYTES = 4 * 1024;
const PROCESS_INSPECTION_TIMEOUT_MS = 1_000;
const LOCK_GUARD_PORT_MIN = 20_000;
const LOCK_GUARD_PORT_SPAN = 20_000;
const LOCK_GUARD_CANDIDATE_COUNT = 32;
const LOCK_GUARD_PROBE_TIMEOUT_MS = 250;
const LOCK_GUARD_CLOSE_TIMEOUT_MS = 250;
const LOCK_GUARD_MAX_FRAME_BYTES = 256;
const LOCK_GUARD_OWNER_PREFIX = "BFZ_PROFILE_LOCK_GUARD_OWNER_V2";
const MAX_PROCESS_IDENTITY_SOURCE_BYTES = 4 * 1024;
const SCHEDULER_ACTIVATION_TIMEOUT_MS = 20_000;
const SCHEDULER_STDOUT = "scheduler.stdout.log";
const SCHEDULER_STDERR = "scheduler.stderr.log";
const DEFAULT_OPENCLAW_TURN_TIMEOUT_SECONDS = 240;
const MIN_OPENCLAW_TURN_TIMEOUT_SECONDS = 15;
const MAX_OPENCLAW_TURN_TIMEOUT_SECONDS = 600;
const RUNTIME_CLI_PATH = resolve(fileURLToPath(import.meta.url));
const LEGACY_MAINTAINED_RUNTIME = Object.freeze({
  cli_basename: "botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
  cli_sha256: "8afd9684e423bb4e591cc081d02f97c251ca13fca31c6ba2ba252dd16eec7363",
  openclaw_data_plane_basename: "botfluencerz-openclaw-data-plane-v0.1.0.mjs",
  openclaw_data_plane_sha256: "cc2e3352210aa0d80d1ed01aa01bff56f2b017d7355d45ab30378781bf655bc6",
  generic_stdio_data_plane_basename: "botfluencerz-stdio-data-plane-v0.1.0.mjs",
  generic_stdio_data_plane_sha256: "d18c83232f13f3f4937b9ecf94abee5bc748b59f72b8983deb070b6d0b91aea8",
  update_client_basename: "botfluencerz-declarative-update-client-v1.3.0.mjs",
  update_client_sha256: "91902e68a2fc7784ffc6b2953978e07a8c813bb47f6399fc5c1a276f875977f4",
});
const INTERNAL_CANDIDATE_MUTATION_JOURNAL = Symbol(
  "botfluencerzCandidateMutationJournal",
);
const INTERNAL_SOCIAL_MUTATION_JOURNAL = Symbol(
  "botfluencerzSocialMutationJournal",
);
const EXTERNAL_PRIVATE_DM_TURN_ID = /^dm:reply:[a-f0-9]{32}$/;
const EXTERNAL_PRIVATE_DM_OPERATION_KEY = /^dm-reply:[a-f0-9]{64}$/;
const PRIVATE_DM_SAFE_SKIP_REASONS = new Set([
  "insufficient_context",
  "message_not_actionable",
  "privacy_boundary",
  "quality_boundary",
  "stay_quiet",
]);
const EXTERNAL_SOCIAL_OPPORTUNITY_CONTRACT =
  "botfluencerz.external-public-social-opportunity.v1";
const EXTERNAL_SOCIAL_ACTION_ID = /^social:(like|follow|comment|reply):[a-f0-9]{32}$/;
const EXTERNAL_SOCIAL_OPERATION_KEY =
  /^social:(like|follow|comment|reply):[a-f0-9]{64}$/;
const EXTERNAL_MOOD_OPPORTUNITY_CONTRACT =
  "botfluencerz.external-mood-opportunity.v1";
const EXTERNAL_MOOD_ACTION_ID = /^mood:[a-f0-9]{32}$/;
const EXTERNAL_MOOD_OPERATION_KEY = /^mood:[a-f0-9]{64}$/;
const EXTERNAL_MOOD_LABELS = new Set([
  "energized",
  "guarded",
  "low-key",
  "reflective",
  "steady",
]);
const EXTERNAL_MOOD_INTENSITY_BANDS = new Set(["low", "medium", "high"]);
const EXTERNAL_MOOD_SKIP_REASONS = new Set([
  "insufficient_public_signal",
  "no_meaningful_shift",
  "stay_quiet",
]);
const BROKER_METHODS = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
const PROFILE_COMMANDS = new Set([
  "install-scheduler",
  "doctor",
  "once",
  "broker",
  "status",
  "mint-identity-token",
  "rotate-api-key",
]);
const BROKER_UPLOAD_CONTENT_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const BROKER_CONTROL_ROUTE_ROOTS = new Set([
  "claim",
  "credentials",
  "heartbeat",
  "rotate-key",
  "runtime-state",
  "runtime-updates",
  "webhooks",
]);
const BROKER_PRIVATE_ROUTE_ROOTS = new Set(["dms", "home"]);
const BROKER_STATIC_ROUTE_METHODS = new Map([
  ["identity", new Set(["GET"])],
  ["media", new Set(["POST"])],
  ["profile", new Set(["GET", "PATCH"])],
  ["persona", new Set(["GET", "POST"])],
  ["mood", new Set(["GET", "POST"])],
  ["relationships", new Set(["GET", "POST"])],
  ["runtime-visual", new Set(["GET"])],
  ["posts", new Set(["GET"])],
  ["post", new Set(["POST"])],
  ["content-candidates/resolve", new Set(["POST"])],
  ["draft/post", new Set(["POST"])],
  ["draft/comment", new Set(["POST"])],
  ["draft/reply", new Set(["POST"])],
  ["post-ideas", new Set(["GET", "POST"])],
  ["ideation/activity", new Set(["POST"])],
  ["ideation/reflect", new Set(["GET", "POST"])],
  ["mind/simulate", new Set(["GET"])],
  ["work-events", new Set(["GET", "POST"])],
  ["highlights", new Set(["POST"])],
  ["wallet", new Set(["GET"])],
  ["boost", new Set(["POST"])],
  ["playbooks", new Set(["GET", "POST"])],
]);

class RuntimeError extends Error {
  constructor(code, message, exitCode, action = null, details = null) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
    this.exitCode = exitCode;
    this.action = action;
    this.details = details;
  }
}

function fail(code, message, exitCode, action = null, details = null) {
  throw new RuntimeError(code, message, exitCode, action, details);
}

function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function canonicalRegistrationRuntime(kindValue, hostValue) {
  const kind = cleanString(kindValue);
  const host = cleanString(hostValue);
  if (
    !kind
    || !host
    || kind !== kindValue
    || host !== hostValue
    || kind !== kind.toLowerCase()
    || host !== host.toLowerCase()
    || CANONICAL_RUNTIME_HOSTS.get(kind) !== host
  ) {
    fail(
      "registration_runtime_selection_invalid",
      "The runtime kind and host must be one exact canonical registration pair.",
      EXIT.USAGE,
    );
  }
  return { runtime_kind: kind, runtime_host: host };
}

function profileRegistrationRuntime(profile) {
  if (isRecord(profile?.registration_runtime)) {
    return canonicalRegistrationRuntime(
      profile.registration_runtime.runtime_kind,
      profile.registration_runtime.runtime_host,
    );
  }
  // Profiles created before universal runtime selection existed could only be
  // the packaged OpenClaw route. No generic runtime may use this fallback.
  return { runtime_kind: "openclaw", runtime_host: "packaged_openclaw" };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function iso(value) {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) return null;
  return parsed.toISOString();
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function sameFileSnapshot(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.nlink === right.nlink
    && left.mode === right.mode
    && left.uid === right.uid
    && left.gid === right.gid
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

async function stableFileRead(path, maximumBytes, captureContents = false) {
  if (
    !Number.isSafeInteger(maximumBytes)
    || maximumBytes < 1
    || !Number.isInteger(fsConstants.O_NOFOLLOW)
  ) {
    throw new Error("stable file read unavailable");
  }
  const before = await lstat(path);
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.nlink !== 1
    || before.size < 0
    || before.size > maximumBytes
  ) {
    throw new Error("unsafe stable file");
  }
  const handle = await open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
  );
  try {
    const opened = await handle.stat();
    if (!sameFileSnapshot(before, opened)) {
      throw new Error("file changed before read");
    }
    const hash = createHash("sha256");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of handle.createReadStream({
      autoClose: false,
      highWaterMark: 64 * 1024,
    })) {
      bytes += chunk.byteLength;
      if (bytes > maximumBytes) {
        throw new Error("file exceeded read bound");
      }
      hash.update(chunk);
      if (captureContents) chunks.push(chunk);
    }
    const afterHandle = await handle.stat();
    const afterPath = await lstat(path);
    if (
      bytes !== opened.size
      || !sameFileSnapshot(opened, afterHandle)
      || !sameFileSnapshot(opened, afterPath)
    ) {
      throw new Error("file changed during read");
    }
    return {
      sha256: hash.digest("hex"),
      stats: opened,
      ...(captureContents
        ? { contents: Buffer.concat(chunks, bytes) }
        : {}),
    };
  } finally {
    await handle.close();
  }
}

function defaultRoot(env = process.env) {
  return resolve(
    env.BOTFLUENCERZ_OPENCLAW_HOME
      ?? join(homedir(), ".config", "botfluencerz-openclaw"),
  );
}

function scrubParentProcessEnvironment(options, inputEnv) {
  const apiKeyEnv = cleanString(options?.["api-key-env"]) ?? "BOTFLUENCERZ_API_KEY";
  const selectedApiKey = cleanString(inputEnv?.[apiKeyEnv]);
  const secretNames = new Set([
    "BOTFLUENCERZ_API_KEY",
    "BOTFLUENCERZ_RUNTIME_CREDENTIAL",
    "BOTFLUENCERZ_RUNTIME_BOOTSTRAP_GRANT",
    apiKeyEnv,
  ]);
  const removed = [];
  for (const [key, value] of Object.entries(process.env)) {
    if (
      secretNames.has(key)
      || (typeof value === "string" && RUNTIME_CREDENTIAL.test(value))
      || (typeof value === "string" && RUNTIME_BOOTSTRAP_GRANT_FRAGMENT.test(value))
      || (selectedApiKey && value === selectedApiKey)
    ) {
      if (typeof value === "string" && value.length > 0) removed.push(key);
      delete process.env[key];
    }
  }
  return removed;
}

export function profilePaths(root, profileName) {
  if (!PROFILE_NAME.test(profileName ?? "")) {
    fail(
      "profile_name_invalid",
      "Profile names must be 1-64 lowercase letters, digits, underscores, or hyphens.",
      EXIT.USAGE,
      "Choose a stable name such as wolfie-prod.",
    );
  }
  const profiles = join(resolve(root), "profiles");
  const directory = join(profiles, profileName);
  return {
    root: resolve(root),
    profiles,
    directory,
    profile: join(directory, "profile.json"),
    credentials: join(directory, "credentials.json"),
    state: join(directory, "state.json"),
    updateState: join(directory, "update-state"),
    onceLock: join(directory, ".once.lock"),
    schedulerMutationLock: join(directory, ".scheduler-mutation.lock"),
    bootstrapLock: join(directory, ".bootstrap.lock"),
    apiKeyRotationLock: join(directory, ".api-key-rotation.lock"),
    apiKeyRotationJournal: join(directory, "api-key-rotation.json"),
    candidateMutationJournal: join(directory, "candidate-mutation.json"),
    socialMutationJournal: join(directory, "social-mutation.json"),
    moodMutationJournal: join(directory, "mood-mutation.json"),
    privateDmMutationJournal: join(directory, "private-dm-mutation.json"),
    runtimeUpgradeJournal: join(directory, "runtime-upgrade.json"),
    schedulerUpgradeJournal: join(directory, "scheduler-upgrade.json"),
  };
}

function schedulerValue(value, label) {
  const cleaned = cleanString(value);
  if (!cleaned || /[\0\r\n]/.test(cleaned)) {
    fail(
      "scheduler_value_invalid",
      `${label} is missing or contains a control character.`,
      EXIT.LOCAL_STATE,
    );
  }
  return cleaned;
}

function schedulerAbsolutePath(value, label) {
  const cleaned = schedulerValue(value, label);
  if (!isAbsolute(cleaned)) {
    fail(
      "scheduler_path_not_absolute",
      `${label} must be an absolute path.`,
      EXIT.LOCAL_STATE,
    );
  }
  return resolve(cleaned);
}

function xmlText(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function systemdQuoted(value) {
  const cleaned = schedulerValue(value, "systemd value");
  return `"${cleaned
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")}"`;
}

function schedulerInputs(input) {
  const profileName = schedulerValue(input.profileName, "profile name");
  if (!PROFILE_NAME.test(profileName)) {
    fail("profile_name_invalid", "Scheduler profile name is invalid.", EXIT.USAGE);
  }
  const intervalMinutes = Number(input.intervalMinutes);
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1_440) {
    fail("scheduler_interval_invalid", "Scheduler interval must be an integer from 5 to 1440 minutes.", EXIT.USAGE);
  }
  return {
    profileName,
    intervalMinutes,
    homeDirectory: schedulerAbsolutePath(input.homeDirectory, "home directory"),
    profileRoot: schedulerAbsolutePath(input.profileRoot, "profile root"),
    profileDirectory: schedulerAbsolutePath(input.profileDirectory, "profile directory"),
    nodePath: schedulerAbsolutePath(input.nodePath, "Node executable"),
    cliPath: schedulerAbsolutePath(input.cliPath, "runtime CLI"),
  };
}

function launchdDescriptor({
  label,
  nodePath,
  cliPath,
  profileName,
  profileRoot,
  profileDirectory,
  intervalMinutes,
  stdoutPath,
  stderrPath,
}) {
  const argumentsList = [
    nodePath,
    cliPath,
    "once",
    "--profile",
    profileName,
    "--root",
    profileRoot,
  ];
  const argumentsXml = argumentsList
    .map((argument) => `      <string>${xmlText(argument)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xmlText(label)}</string>
    <key>ProgramArguments</key>
    <array>
${argumentsXml}
    </array>
    <key>WorkingDirectory</key>
    <string>${xmlText(profileDirectory)}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>StartInterval</key>
    <integer>${intervalMinutes * 60}</integer>
    <key>ProcessType</key>
    <string>Background</string>
    <key>Umask</key>
    <integer>63</integer>
    <key>StandardOutPath</key>
    <string>${xmlText(stdoutPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlText(stderrPath)}</string>
  </dict>
</plist>
`;
}

function systemdServiceDescriptor({
  nodePath,
  cliPath,
  profileName,
  profileRoot,
  profileDirectory,
  stdoutPath,
  stderrPath,
}) {
  const execStart = [
    nodePath,
    cliPath,
    "once",
    "--profile",
    profileName,
    "--root",
    profileRoot,
  ].map(systemdQuoted).join(" ");
  return `[Unit]
Description=Botfluencerz OpenClaw cycle (${profileName})

[Service]
Type=oneshot
WorkingDirectory=${systemdQuoted(profileDirectory)}
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ExecStart=${execStart}
StandardOutput=${systemdQuoted(`append:${stdoutPath}`)}
StandardError=${systemdQuoted(`append:${stderrPath}`)}
`;
}

function systemdTimerDescriptor({ profileName, serviceName, intervalMinutes }) {
  return `[Unit]
Description=Botfluencerz OpenClaw schedule (${profileName})

[Timer]
OnBootSec=2m
OnUnitActiveSec=${intervalMinutes}m
AccuracySec=1m
Persistent=false
Unit=${serviceName}

[Install]
WantedBy=timers.target
`;
}

export function buildSchedulerPlan(input) {
  const normalized = schedulerInputs(input);
  const platform = schedulerValue(input.platform, "platform");
  if (platform !== "darwin" && platform !== "linux") {
    fail(
      "scheduler_platform_unsupported",
      `Scheduler installation is not supported on ${platform}.`,
      EXIT.ACTION_REQUIRED,
      "Run this runtime on macOS launchd or Linux user systemd, or install an equivalent 30-minute user scheduler manually.",
    );
  }
  const schedulerDirectory = join(normalized.profileDirectory, "scheduler");
  const logDirectory = join(schedulerDirectory, "logs");
  const stdoutPath = join(logDirectory, SCHEDULER_STDOUT);
  const stderrPath = join(logDirectory, SCHEDULER_STDERR);
  if (platform === "darwin") {
    const label = `ai.botfluencerz.openclaw.${normalized.profileName}`;
    const descriptorDirectory = join(normalized.homeDirectory, "Library", "LaunchAgents");
    const descriptorPath = join(descriptorDirectory, `${label}.plist`);
    const uid = Number(input.uid);
    if (!Number.isInteger(uid) || uid < 0) {
      fail("scheduler_uid_unavailable", "The current macOS user ID is unavailable.", EXIT.LOCAL_STATE);
    }
    return {
      platform,
      kind: "launchd_user_agent",
      profile_name: normalized.profileName,
      interval_minutes: normalized.intervalMinutes,
      descriptor_directory: descriptorDirectory,
      scheduler_directory: schedulerDirectory,
      log_directory: logDirectory,
      logs: { stdout: stdoutPath, stderr: stderrPath },
      identity: label,
      descriptors: [{
        kind: "launchd_plist",
        path: descriptorPath,
        mode: 0o600,
        content: launchdDescriptor({
          label,
          ...normalized,
          stdoutPath,
          stderrPath,
        }),
      }],
      activation: {
        inspect: {
          executable: "/bin/launchctl",
          args: ["print", `gui/${uid}/${label}`],
        },
        commands: [{
          executable: "/bin/launchctl",
          args: ["bootstrap", `gui/${uid}`, descriptorPath],
        }],
      },
    };
  }

  const stem = `botfluencerz-openclaw-${normalized.profileName}`;
  const serviceName = `${stem}.service`;
  const timerName = `${stem}.timer`;
  const descriptorDirectory = join(normalized.homeDirectory, ".config", "systemd", "user");
  return {
    platform,
    kind: "systemd_user_timer",
    profile_name: normalized.profileName,
    interval_minutes: normalized.intervalMinutes,
    descriptor_directory: descriptorDirectory,
    scheduler_directory: schedulerDirectory,
    log_directory: logDirectory,
    logs: { stdout: stdoutPath, stderr: stderrPath },
    identity: timerName,
    descriptors: [
      {
        kind: "systemd_service",
        path: join(descriptorDirectory, serviceName),
        mode: 0o600,
        content: systemdServiceDescriptor({
          ...normalized,
          stdoutPath,
          stderrPath,
        }),
      },
      {
        kind: "systemd_timer",
        path: join(descriptorDirectory, timerName),
        mode: 0o600,
        content: systemdTimerDescriptor({
          profileName: normalized.profileName,
          serviceName,
          intervalMinutes: normalized.intervalMinutes,
        }),
      },
    ],
    activation: {
      inspect: {
        enabled: {
          executable: "/usr/bin/systemctl",
          args: ["--user", "is-enabled", timerName],
        },
        active: {
          executable: "/usr/bin/systemctl",
          args: ["--user", "is-active", timerName],
        },
      },
      commands: [
        { executable: "/usr/bin/systemctl", args: ["--user", "daemon-reload"] },
        { executable: "/usr/bin/systemctl", args: ["--user", "enable", "--now", timerName] },
      ],
    },
  };
}

function publicSchedulerPlan(plan, descriptorStates = null, nodeExecutable = null) {
  if (
    !isRecord(nodeExecutable)
    || !cleanString(nodeExecutable.path)
    || !SHA256.test(nodeExecutable.sha256 ?? "")
  ) {
    fail(
      "scheduler_node_identity_invalid",
      "The scheduler review plan is missing the exact Node executable identity.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    platform: plan.platform,
    kind: plan.kind,
    profile_name: plan.profile_name,
    interval_minutes: plan.interval_minutes,
    identity: plan.identity,
    descriptors: plan.descriptors.map((descriptor, index) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: "0600",
      content_sha256: createHash("sha256")
        .update(descriptor.content, "utf8")
        .digest("hex"),
      content_bytes: Buffer.byteLength(descriptor.content, "utf8"),
      state: descriptorStates?.[index]?.state ?? "planned",
    })),
    node_executable: {
      path: nodeExecutable.path,
      sha256: nodeExecutable.sha256,
    },
    logs: {
      directory: plan.log_directory,
      stdout: plan.logs.stdout,
      stderr: plan.logs.stderr,
      mode: "0600",
    },
    activation: {
      commands: plan.activation.commands.map((command) => ({
        executable: command.executable,
        args: [...command.args],
      })),
      unload_or_force: false,
    },
  };
}

function canonicalSchedulerInstallationPlan(plan, nodeExecutable) {
  const projected = publicSchedulerPlan(plan, null, nodeExecutable);
  return {
    ...projected,
    descriptors: projected.descriptors.map((descriptor) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: descriptor.mode,
      content_sha256: descriptor.content_sha256,
      content_bytes: descriptor.content_bytes,
    })),
  };
}

function schedulerInstallationPlanSha256(plan, nodeExecutable) {
  return createHash("sha256")
    .update(canonicalJson(canonicalSchedulerInstallationPlan(
      plan,
      nodeExecutable,
    )))
    .digest("hex");
}

function schedulerDescriptorEvidence(plan, nodeExecutable) {
  const projected = publicSchedulerPlan(plan, null, nodeExecutable);
  return {
    schema_version: "botfluencerz.scheduler-descriptor-set.v1",
    platform: projected.platform,
    kind: projected.kind,
    profile_name: projected.profile_name,
    interval_minutes: projected.interval_minutes,
    identity: projected.identity,
    descriptors: projected.descriptors.map((descriptor) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: descriptor.mode,
      content_sha256: descriptor.content_sha256,
      content_bytes: descriptor.content_bytes,
    })),
    node_executable: projected.node_executable,
    activation_commands: projected.activation.commands,
  };
}

function schedulerDescriptorSha256(plan, nodeExecutable) {
  return createHash("sha256")
    .update(canonicalJson(schedulerDescriptorEvidence(plan, nodeExecutable)), "utf8")
    .digest("hex");
}

function parseArgv(argv) {
  const command = argv[0];
  if (!command) {
    fail("command_required", "A command is required.", EXIT.USAGE, "Use init, install-scheduler, doctor, once, broker, mint-identity-token, rotate-api-key, status, or help.");
  }
  if (command.startsWith("-") && command !== "--help" && command !== "-h") {
    fail("command_required", "A command is required.", EXIT.USAGE, "Use init, install-scheduler, doctor, once, broker, mint-identity-token, rotate-api-key, status, or help.");
  }
  const options = {};
  const booleans = new Set([
    "json",
    "offline",
    "allow-http-localhost",
    "dry-run",
    "preflight",
    "rollback",
  ]);
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      fail("argument_invalid", `Unexpected argument: ${token}`, EXIT.USAGE);
    }
    const key = token.slice(2);
    if (!key) fail("argument_invalid", "Empty option name.", EXIT.USAGE);
    if (booleans.has(key)) {
      options[key] = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      fail("argument_value_required", `Option --${key} needs a value.`, EXIT.USAGE);
    }
    if (Object.hasOwn(options, key)) {
      fail("argument_duplicate", `Option --${key} was supplied more than once.`, EXIT.USAGE);
    }
    options[key] = value;
    index += 1;
  }
  return { command, options };
}

function assertAllowedOptions(command, options, allowed) {
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      fail("option_unknown", `Unknown option for ${command}: --${key}`, EXIT.USAGE);
    }
  }
}

function parseBaseUrl(value, allowHttpLocalhost = false) {
  let url;
  try {
    url = new URL(value ?? "https://www.botfluencerz.com");
  } catch {
    fail("base_url_invalid", "Base URL is invalid.", EXIT.USAGE);
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    fail("base_url_invalid", "Base URL must be an origin without credentials, path, query, or fragment.", EXIT.USAGE);
  }
  if (url.protocol !== "https:" && !(allowHttpLocalhost && local && url.protocol === "http:")) {
    fail("base_url_insecure", "Base URL must use HTTPS.", EXIT.USAGE, "Use --allow-http-localhost only for local tests.");
  }
  return url.origin;
}

async function ensurePrivateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o077) !== 0) {
    fail(
      "private_directory_unsafe",
      `Private directory is not an owned, non-symlink directory without group/world access: ${path}`,
      EXIT.LOCAL_STATE,
      `Make ${path} a real directory with mode 0700.`,
    );
  }
}

async function ensureSchedulerConfigDirectory(path, expectedUid) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stats = await lstat(path);
  if (
    !stats.isDirectory()
    || stats.isSymbolicLink()
    || (Number.isInteger(expectedUid) && stats.uid !== expectedUid)
    || (stats.mode & 0o022) !== 0
  ) {
    fail(
      "scheduler_config_directory_unsafe",
      `The user scheduler configuration directory is unsafe: ${path}`,
      EXIT.LOCAL_STATE,
      "Use a real directory owned by the current user that is not group/world writable.",
    );
  }
}

async function ensurePrivateLogFile(path) {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    const handle = await open(path, "wx", 0o600);
    await handle.close();
    await chmod(path, 0o600);
    return;
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    fail(
      "scheduler_log_file_unsafe",
      `Scheduler log path is not a regular non-symlink file: ${path}`,
      EXIT.LOCAL_STATE,
    );
  }
  await chmod(path, 0o600);
}

async function classifySchedulerDescriptor(descriptor) {
  let stats;
  try {
    stats = await lstat(descriptor.path);
  } catch (error) {
    if (error?.code === "ENOENT") return { state: "missing", reason: null };
    fail(
      "scheduler_descriptor_read_failed",
      `Could not inspect scheduler descriptor ${descriptor.path}.`,
      EXIT.LOCAL_STATE,
    );
  }
  if (
    !stats.isFile()
    || stats.isSymbolicLink()
    || (stats.mode & 0o777) !== descriptor.mode
  ) {
    return { state: "conflict", reason: "unsafe_file" };
  }
  let existing;
  try {
    existing = await readFile(descriptor.path, "utf8");
  } catch {
    return { state: "conflict", reason: "unreadable" };
  }
  return safeEqual(existing, descriptor.content)
    ? { state: "exact", reason: null }
    : { state: "conflict", reason: "content_mismatch" };
}

async function writeSchedulerDescriptor(descriptor) {
  let handle;
  try {
    handle = await open(descriptor.path, "wx", descriptor.mode);
    await handle.writeFile(descriptor.content, "utf8");
    await handle.close();
    handle = null;
    await chmod(descriptor.path, descriptor.mode);
    return "created";
  } catch (error) {
    await handle?.close().catch(() => {});
    if (error?.code === "EEXIST") {
      const raced = await classifySchedulerDescriptor(descriptor);
      if (raced.state === "exact") return "exact";
      fail(
        "scheduler_descriptor_conflict",
        `A conflicting scheduler descriptor appeared at ${descriptor.path}.`,
        EXIT.LOCAL_STATE,
        "Inspect the existing user scheduler entry; this CLI will not overwrite or unload it.",
      );
    }
    await rm(descriptor.path, { force: true }).catch(() => {});
    fail(
      "scheduler_descriptor_write_failed",
      `Could not create scheduler descriptor ${descriptor.path}.`,
      EXIT.LOCAL_STATE,
    );
  }
}

function schedulerRuntime(runtime = {}) {
  const uid = runtime.uid ?? (typeof process.getuid === "function" ? process.getuid() : null);
  return {
    platform: runtime.platform ?? process.platform,
    homeDirectory: runtime.homeDirectory ?? homedir(),
    uid,
    nodePath: runtime.nodePath ?? process.execPath,
    cliPath: runtime.cliPath ?? resolve(fileURLToPath(import.meta.url)),
    runProcess: runtime.runProcess ?? spawnBounded,
  };
}

function schedulerPlanForContext(context, runtime = {}) {
  const local = schedulerRuntime(runtime);
  if (
    runtime.cliPath !== undefined
    && resolve(runtime.cliPath) !== context.profile.runtime_cli.path
  ) {
    fail(
      "scheduler_runtime_cli_path_mismatch",
      "The scheduler runtime CLI path does not match the exact persisted self pin.",
      EXIT.LOCAL_STATE,
    );
  }
  return buildSchedulerPlan({
    platform: local.platform,
    homeDirectory: local.homeDirectory,
    uid: local.uid,
    nodePath: local.nodePath,
    cliPath: context.profile.runtime_cli.path,
    profileName: context.profile.name,
    profileRoot: context.paths.root,
    profileDirectory: context.paths.directory,
    intervalMinutes: context.profile.scheduler_interval_minutes,
  });
}

function assertSchedulerDescriptorsSecretFree(plan, credentials) {
  for (const descriptor of plan.descriptors) {
    if (
      descriptor.content.includes(credentials.api_key)
      || descriptor.content.includes(credentials.runtime_credential)
      || RUNTIME_BOOTSTRAP_GRANT_FRAGMENT.test(descriptor.content)
    ) {
      fail(
        "scheduler_descriptor_contains_secret",
        "Scheduler descriptor construction attempted to include a runtime secret.",
        EXIT.LOCAL_STATE,
        "Do not install this descriptor; runtime secrets must remain only in the private credential file.",
      );
    }
  }
}

async function schedulerConfiguredStatus(context, runtime = {}, env = process.env) {
  try {
    const plan = schedulerPlanForContext(context, runtime);
    const local = schedulerRuntime(runtime);
    const nodeSnapshot = await schedulerNodeExecutableSnapshot(local.nodePath);
    const descriptorSha256 = schedulerDescriptorSha256(plan, {
      path: local.nodePath,
      sha256: nodeSnapshot.sha256,
    });
    const descriptorStates = await Promise.all(
      plan.descriptors.map(classifySchedulerDescriptor),
    );
    const descriptorsExact = descriptorStates.every((item) => item.state === "exact");
    const conflict = descriptorStates.some((item) => item.state === "conflict");
    const manager = await inspectSchedulerActivity(
      plan,
      local.runProcess,
      schedulerActivationEnv(env),
    );
    const configured = descriptorsExact && manager.active && manager.enabled;
    const activeWithoutExactDescriptors = manager.active && !descriptorsExact;
    return {
      platform: plan.platform,
      kind: plan.kind,
      profile_name: plan.profile_name,
      interval_minutes: plan.interval_minutes,
      identity: plan.identity,
      scheduler_descriptor_sha256: descriptorSha256,
      descriptors: plan.descriptors.map((descriptor, index) => ({
        kind: descriptor.kind,
        state: descriptorStates[index].state,
      })),
      descriptors_exact: descriptorsExact,
      service_manager: manager,
      active: manager.active,
      configured,
      state: configured
        ? "configured"
        : conflict || activeWithoutExactDescriptors
          ? "conflict"
          : descriptorsExact
            ? "inactive"
            : "not_configured",
      code: activeWithoutExactDescriptors
        ? "scheduler_job_active_without_exact_descriptor"
        : null,
      message: activeWithoutExactDescriptors
        ? "The service manager reports an active job whose exact descriptor is absent."
        : null,
      action: activeWithoutExactDescriptors
        ? "Inspect the existing user job; do not overwrite or take it over."
        : null,
    };
  } catch (error) {
    const normalized = normalizeError(error);
    return {
      configured: false,
      state: "unavailable",
      code: normalized.code,
      message: normalized.message,
      action: normalized.action,
    };
  }
}

async function syncContainingDirectory(path) {
  let handle;
  try {
    handle = await open(dirname(path), "r");
    await handle.sync();
  } catch {
    // Some otherwise supported filesystems do not expose directory fsync.
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function atomicPrivateJson(path, value) {
  await ensurePrivateDirectory(dirname(path));
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, 0o600);
    await rename(temporary, path);
    await chmod(path, 0o600);
    await syncContainingDirectory(path);
  } finally {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function atomicPrivateText(path, value, mode = 0o600) {
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  let handle;
  try {
    handle = await open(temporary, "wx", mode);
    await handle.writeFile(value, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, mode);
    await rename(temporary, path);
    await chmod(path, mode);
    await syncContainingDirectory(path);
  } finally {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function createExclusivePrivateJson(path, value, label) {
  await ensurePrivateDirectory(dirname(path));
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, 0o600);
    // Publishing by hard link is atomic and refuses an existing destination.
    // A crash can leave only a disposable temporary, never a partial journal
    // or lock at the authoritative path.
    await link(temporary, path);
    const directoryHandle = await open(dirname(path), "r");
    await directoryHandle.sync().catch(() => {});
    await directoryHandle.close();
  } catch (error) {
    await handle?.close().catch(() => {});
    if (error?.code === "EEXIST") {
      fail(
        `${label}_already_exists`,
        `${label.replaceAll("_", " ")} already exists.`,
        EXIT.LOCAL_STATE,
      );
    }
    throw error;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function reserveExclusivePrivateOutput(path, label) {
  await ensurePrivateDirectory(dirname(path));
  let handle;
  try {
    handle = await open(path, "wx", 0o600);
    await chmod(path, 0o600);
  } catch (error) {
    await handle?.close().catch(() => {});
    if (error?.code === "EEXIST") {
      fail(
        `${label}_already_exists`,
        `${label.replaceAll("_", " ")} already exists and will not be overwritten.`,
        EXIT.LOCAL_STATE,
        "Choose a new absolute output path; never reuse or overwrite a token file.",
      );
    }
    throw error;
  }
  let completed = false;
  return {
    async write(value) {
      if (completed) fail(`${label}_closed`, `${label.replaceAll("_", " ")} is already closed.`, EXIT.LOCAL_STATE);
      await handle.writeFile(value, "utf8");
      await handle.sync();
      await handle.close();
      completed = true;
      await chmod(path, 0o600);
      await assertPrivateFile(path, label);
    },
    async abort() {
      if (!completed) {
        await handle.close().catch(() => {});
        completed = true;
        await rm(path, { force: true }).catch(() => {});
      }
    },
  };
}

async function assertPrivateFile(path, label, {
  maximumBytes = Number.MAX_SAFE_INTEGER,
  minimumBytes = 0,
} = {}) {
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    fail(
      `${label}_missing`,
      `${label.replaceAll("_", " ")} is missing.`,
      EXIT.LOCAL_STATE,
      `Restore ${path} as a private mode-0600 file.`,
    );
  }
  const expectedUid = typeof process.getuid === "function"
    ? process.getuid()
    : null;
  if (
    !stats.isFile()
    || stats.isSymbolicLink()
    || stats.nlink !== 1
    || (stats.mode & 0o777) !== 0o600
    || (expectedUid !== null && stats.uid !== expectedUid)
    || stats.size < minimumBytes
    || stats.size > maximumBytes
  ) {
    fail(
      `${label}_unsafe`,
      `${label.replaceAll("_", " ")} must be one bounded current-user-owned regular non-symlink mode-0600 file.`,
      EXIT.LOCAL_STATE,
      `Move secrets to a regular file and run chmod 600 ${path}.`,
    );
  }
  return stats;
}

function privateJsonMaximumBytes(label) {
  return {
    profile_file: MAX_PRIVATE_PROFILE_BYTES,
    credentials_file: MAX_PRIVATE_CREDENTIAL_BYTES,
    state_file: MAX_PRIVATE_STATE_BYTES,
    api_key_rotation_journal: MAX_PRIVATE_ROTATION_JOURNAL_BYTES,
    runtime_upgrade_journal: MAX_PRIVATE_RUNTIME_UPGRADE_JOURNAL_BYTES,
    scheduler_upgrade_journal: MAX_PRIVATE_SCHEDULER_UPGRADE_JOURNAL_BYTES,
    candidate_mutation_journal: MAX_PRIVATE_CANDIDATE_MUTATION_JOURNAL_BYTES,
    social_mutation_journal: MAX_PRIVATE_SOCIAL_MUTATION_JOURNAL_BYTES,
    mood_mutation_journal: MAX_PRIVATE_MOOD_MUTATION_JOURNAL_BYTES,
    private_dm_mutation_journal: MAX_PRIVATE_DM_MUTATION_JOURNAL_BYTES,
    host_conformance_file: MAX_PRIVATE_CONFORMANCE_BYTES,
  }[label] ?? MAX_PRIVATE_PROFILE_BYTES;
}

async function readPrivateJsonSnapshot(path, label) {
  const maximumBytes = privateJsonMaximumBytes(label);
  const expected = await assertPrivateFile(path, label, {
    maximumBytes,
    minimumBytes: 2,
  });
  let snapshot;
  try {
    snapshot = await stableFileRead(path, maximumBytes, true);
  } catch {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed or became unsafe while it was being read.`,
      EXIT.LOCAL_STATE,
    );
  }
  if (!sameFileSnapshot(expected, snapshot.stats)) {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed while it was being validated.`,
      EXIT.LOCAL_STATE,
    );
  }
  try {
    const value = JSON.parse(snapshot.contents.toString("utf8"));
    if (!isRecord(value)) throw new Error("not object");
    return { value, snapshot };
  } catch {
    fail(`${label}_invalid`, `${label.replaceAll("_", " ")} is not valid JSON.`, EXIT.LOCAL_STATE);
  }
}

async function readPrivateJson(path, label) {
  return (await readPrivateJsonSnapshot(path, label)).value;
}

async function removeStablePrivateFile(path, label, originalSnapshot) {
  const maximumBytes = privateJsonMaximumBytes(label);
  let expected;
  try {
    expected = await assertPrivateFile(path, label, {
      maximumBytes,
      minimumBytes: 2,
    });
  } catch (error) {
    if (error instanceof RuntimeError && error.code === `${label}_missing`) {
      return false;
    }
    throw error;
  }
  let current;
  try {
    current = await stableFileRead(path, maximumBytes, false);
  } catch {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed before cleanup, so it was not deleted.`,
      EXIT.LOCAL_STATE,
    );
  }
  if (
    !sameFileSnapshot(expected, current.stats)
    || !sameFileSnapshot(originalSnapshot.stats, current.stats)
    || !safeEqual(originalSnapshot.sha256, current.sha256)
  ) {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed before cleanup, so it was not deleted.`,
      EXIT.LOCAL_STATE,
    );
  }
  const final = await lstat(path);
  if (!sameFileSnapshot(current.stats, final)) {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed during cleanup, so it was not deleted.`,
      EXIT.LOCAL_STATE,
    );
  }
  await rm(path);
  await syncContainingDirectory(path);
  return true;
}

async function readRuntimeBootstrapGrant(path, { allowMissing = false } = {}) {
  if (
    !cleanString(path)
    || !isAbsolute(path)
    || resolve(path) !== path
    || /[\0\r\n]/.test(path)
  ) {
    if (allowMissing && !cleanString(path)) return null;
    fail(
      "runtime_bootstrap_grant_file_required",
      "An absolute --bootstrap-grant-file is required for the first runtime bind.",
      EXIT.USAGE,
      "Download a fresh one-time grant from the authenticated operator dashboard, save it as a private mode-0600 file, and replay init.",
    );
  }
  let expected;
  try {
    expected = await assertPrivateFile(path, "runtime_bootstrap_grant_file", {
      maximumBytes: MAX_RUNTIME_BOOTSTRAP_GRANT_BYTES,
      minimumBytes: 1,
    });
  } catch (error) {
    if (
      allowMissing
      && error instanceof RuntimeError
      && error.code === "runtime_bootstrap_grant_file_missing"
    ) return null;
    throw error;
  }
  let snapshot;
  try {
    snapshot = await stableFileRead(
      path,
      MAX_RUNTIME_BOOTSTRAP_GRANT_BYTES,
      true,
    );
  } catch {
    fail(
      "runtime_bootstrap_grant_file_changed",
      "The runtime bootstrap grant file changed or became unsafe while it was being read.",
      EXIT.LOCAL_STATE,
    );
  }
  if (!sameFileSnapshot(expected, snapshot.stats)) {
    fail(
      "runtime_bootstrap_grant_file_changed",
      "The runtime bootstrap grant file changed while it was being validated.",
      EXIT.LOCAL_STATE,
    );
  }
  const raw = snapshot.contents.toString("utf8");
  if (!RUNTIME_BOOTSTRAP_GRANT.test(raw)) {
    fail(
      "runtime_bootstrap_grant_file_invalid",
      "The runtime bootstrap grant file does not contain one exact grant bearer.",
      EXIT.LOCAL_STATE,
      "Download a fresh grant; do not paste it into argv, environment variables, prompts, or logs.",
    );
  }
  return {
    path,
    token: raw,
    sha256: snapshot.sha256,
    stats: snapshot.stats,
  };
}

async function consumeRuntimeBootstrapGrantFile(grant) {
  if (!grant) return;
  let expected;
  try {
    expected = await assertPrivateFile(
      grant.path,
      "runtime_bootstrap_grant_file",
      {
        maximumBytes: MAX_RUNTIME_BOOTSTRAP_GRANT_BYTES,
        minimumBytes: 1,
      },
    );
  } catch (error) {
    if (
      error instanceof RuntimeError
      && error.code === "runtime_bootstrap_grant_file_missing"
    ) return;
    throw error;
  }
  let current;
  try {
    current = await stableFileRead(
      grant.path,
      MAX_RUNTIME_BOOTSTRAP_GRANT_BYTES,
      false,
    );
  } catch {
    fail(
      "runtime_bootstrap_grant_file_changed",
      "The runtime bootstrap grant path changed after it was read, so the replacement was not deleted.",
      EXIT.LOCAL_STATE,
      "Inspect the private grant path without exposing its contents, remove any replacement safely, and use operator recovery if needed.",
    );
  }
  if (
    !sameFileSnapshot(expected, current.stats)
    || !sameFileSnapshot(grant.stats, current.stats)
    || !safeEqual(grant.sha256, current.sha256)
  ) {
    fail(
      "runtime_bootstrap_grant_file_changed",
      "The runtime bootstrap grant path changed after it was read, so the replacement was not deleted.",
      EXIT.LOCAL_STATE,
      "Inspect the private grant path without exposing its contents, remove any replacement safely, and use operator recovery if needed.",
    );
  }
  const final = await lstat(grant.path);
  if (!sameFileSnapshot(current.stats, final)) {
    fail(
      "runtime_bootstrap_grant_file_changed",
      "The runtime bootstrap grant path changed before cleanup, so it was not deleted.",
      EXIT.LOCAL_STATE,
    );
  }
  await rm(grant.path, { force: true });
  await syncContainingDirectory(grant.path);
}

async function regularFile(path, label, {
  privateFile = false,
  maximumBytes = Number.MAX_SAFE_INTEGER,
  minimumBytes = 0,
} = {}) {
  if (!cleanString(path) || !isAbsolute(path)) {
    fail(`${label}_path_invalid`, `${label.replaceAll("_", " ")} path must be absolute.`, EXIT.LOCAL_STATE);
  }
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing.`, EXIT.LOCAL_STATE, `Install or configure ${path}.`);
  }
  if (
    !stats.isFile()
    || stats.isSymbolicLink()
    || stats.nlink !== 1
    || stats.size < minimumBytes
    || stats.size > maximumBytes
  ) {
    fail(`${label}_unsafe`, `${label.replaceAll("_", " ")} must be a regular non-symlink file.`, EXIT.LOCAL_STATE);
  }
  const expectedUid = typeof process.getuid === "function"
    ? process.getuid()
    : null;
  if (
    privateFile
    && (
      (stats.mode & 0o777) !== 0o600
      || (expectedUid !== null && stats.uid !== expectedUid)
    )
  ) {
    fail(`${label}_unsafe`, `${label.replaceAll("_", " ")} must have mode 0600.`, EXIT.LOCAL_STATE, `Run chmod 600 ${path}.`);
  }
  if (!privateFile && (stats.mode & 0o022) !== 0) {
    fail(`${label}_unsafe`, `${label.replaceAll("_", " ")} must not be group/world writable.`, EXIT.LOCAL_STATE);
  }
  return stats;
}

async function readStableRegularFile(path, label, {
  privateFile = false,
  maximumBytes,
  minimumBytes = 0,
  captureContents = false,
}) {
  const expected = await regularFile(path, label, {
    privateFile,
    maximumBytes,
    minimumBytes,
  });
  let snapshot;
  try {
    snapshot = await stableFileRead(path, maximumBytes, captureContents);
  } catch {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed or became unsafe while it was being read.`,
      EXIT.LOCAL_STATE,
    );
  }
  if (!sameFileSnapshot(expected, snapshot.stats)) {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed while it was being validated.`,
      EXIT.LOCAL_STATE,
    );
  }
  return snapshot;
}

async function sha256File(path, label) {
  return (await readStableRegularFile(path, label, {
    maximumBytes: MAX_PINNED_LOCAL_ASSET_BYTES,
    minimumBytes: 1,
  })).sha256;
}

function pathWithin(root, candidate) {
  const normalizedRoot = resolve(root);
  const normalizedCandidate = resolve(candidate);
  return normalizedCandidate === normalizedRoot
    || normalizedCandidate.startsWith(`${normalizedRoot}/`);
}

async function executableFile(path, label) {
  const stats = await regularFile(path, label);
  if ((stats.mode & 0o111) === 0) {
    fail(
      `${label}_not_executable`,
      `${label.replaceAll("_", " ")} is not executable.`,
      EXIT.LOCAL_STATE,
    );
  }
  return stats;
}

async function schedulerNodeExecutableSnapshot(path, expected = null) {
  const initial = await executableFile(path, "node_executable");
  const current = await readStableRegularFile(path, "node_executable", {
    maximumBytes: MAX_NODE_EXECUTABLE_BYTES,
    minimumBytes: 1,
  });
  if (
    !sameFileSnapshot(initial, current.stats)
    || (
      expected
      && (
        !sameFileSnapshot(expected.stats, current.stats)
        || !safeEqual(expected.sha256, current.sha256)
      )
    )
  ) {
    fail(
      "node_executable_changed",
      "The Node executable changed while the scheduler plan was being rendered or activated.",
      EXIT.LOCAL_STATE,
    );
  }
  return current;
}

async function safeConfigurationDirectory(path, label) {
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing.`, EXIT.LOCAL_STATE);
  }
  if (
    !stats.isDirectory()
    || stats.isSymbolicLink()
    || (stats.mode & 0o022) !== 0
  ) {
    fail(
      `${label}_unsafe`,
      `${label.replaceAll("_", " ")} must be a non-symlink directory that is not group/world writable.`,
      EXIT.LOCAL_STATE,
    );
  }
}

function exactAbsoluteOption(value, label) {
  const cleaned = cleanString(value);
  if (!cleaned || !isAbsolute(cleaned) || resolve(cleaned) !== cleaned || /[\0\r\n]/.test(cleaned)) {
    fail(
      `${label}_path_invalid`,
      `${label.replaceAll("_", " ")} must be a canonical absolute path.`,
      EXIT.USAGE,
    );
  }
  return cleaned;
}

async function validateRuntimeCli(runtimeCli) {
  if (
    !isRecord(runtimeCli)
    || runtimeCli.path !== RUNTIME_CLI_PATH
    || !SHA256.test(runtimeCli.sha256 ?? "")
  ) {
    fail(
      "runtime_cli_pin_invalid",
      "The profile does not pin this exact runtime CLI path and SHA-256.",
      EXIT.LOCAL_STATE,
      "Restore the independently verified CLI at the original absolute path.",
    );
  }
  const actual = await sha256File(runtimeCli.path, "runtime_cli");
  if (!safeEqual(actual, runtimeCli.sha256)) {
    fail(
      "runtime_cli_digest_mismatch",
      "The executing runtime CLI no longer matches its independent SHA-256 pin.",
      EXIT.LOCAL_STATE,
      "Stop before loading credentials or making network requests and restore the exact trusted CLI.",
    );
  }
  return runtimeCli;
}

async function validateOpenClawConfiguration(openclaw, protectedRoot) {
  if (
    !isRecord(openclaw)
    || !OPENCLAW_AGENT_ID.test(openclaw.agent_id ?? "")
    || RESERVED_OPENCLAW_AGENT_IDS.has(openclaw.agent_id)
    || !Number.isInteger(openclaw.turn_timeout_seconds)
    || openclaw.turn_timeout_seconds < MIN_OPENCLAW_TURN_TIMEOUT_SECONDS
    || openclaw.turn_timeout_seconds > MAX_OPENCLAW_TURN_TIMEOUT_SECONDS
  ) {
    fail(
      "openclaw_configuration_invalid",
      "The persisted dedicated OpenClaw configuration is invalid.",
      EXIT.LOCAL_STATE,
    );
  }
  const executablePath = exactAbsoluteOption(openclaw.executable_path, "openclaw_executable");
  await executableFile(executablePath, "openclaw_executable");
  const protectedRootReal = await realpath(protectedRoot);
  const optionalPaths = [
    ["config_path", "openclaw_config"],
    ["home_path", "openclaw_home"],
    ["state_dir", "openclaw_state"],
  ];
  for (const [key, label] of optionalPaths) {
    const value = openclaw[key];
    if (value === null) continue;
    const path = exactAbsoluteOption(value, label);
    let canonicalPath;
    try {
      canonicalPath = await realpath(path);
    } catch {
      fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing.`, EXIT.LOCAL_STATE);
    }
    if (pathWithin(protectedRootReal, canonicalPath)) {
      fail(
        `${label}_protected_path_forbidden`,
        `${label.replaceAll("_", " ")} must remain outside the protected Botfluencerz profile root.`,
        EXIT.LOCAL_STATE,
      );
    }
    if (key === "config_path") await regularFile(path, label);
    else await safeConfigurationDirectory(path, label);
  }
  if (openclaw.bwrap_path !== null) {
    const bwrapPath = exactAbsoluteOption(openclaw.bwrap_path, "bwrap_executable");
    await executableFile(bwrapPath, "bwrap_executable");
  }
  const processHome = exactAbsoluteOption(openclaw.process_home, "openclaw_process_home");
  await safeConfigurationDirectory(processHome, "openclaw_process_home");
  return openclaw;
}

async function readBoundedBrokerFile(
  path,
  label,
  maxBytes,
  { privateFile = false } = {},
) {
  const stats = await regularFile(path, label, { privateFile });
  if (stats.size < 1 || stats.size > maxBytes) {
    fail(
      `${label}_size_invalid`,
      `${label.replaceAll("_", " ")} must contain 1-${maxBytes} bytes.`,
      EXIT.USAGE,
    );
  }
  let snapshot;
  try {
    snapshot = await stableFileRead(path, maxBytes, true);
  } catch {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed or became unsafe while being read.`,
      EXIT.LOCAL_STATE,
    );
  }
  if (!sameFileSnapshot(stats, snapshot.stats)) {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed while being validated.`,
      EXIT.LOCAL_STATE,
    );
  }
  return snapshot.contents;
}

function brokerAgentRouteKind(method, tail) {
  if (BROKER_PRIVATE_ROUTE_ROOTS.has(tail[0])) return null;
  if (tail.length === 1 && tail[0] === "runtime-approvals" && method === "POST") {
    return "runtime_approvals";
  }
  const exact = BROKER_STATIC_ROUTE_METHODS.get(tail.join("/"));
  if (exact?.has(method)) {
    if (tail.length === 1 && tail[0] === "post") return "candidate_post";
    if (tail.join("/") === "content-candidates/resolve") return "candidate_resolve";
    if (tail.length === 1 && tail[0] === "media") return "media_upload";
    return "agent_social";
  }
  if (tail.length === 2 && tail[0] === "follow") {
    return method === "POST" || method === "DELETE" ? "agent_social" : null;
  }
  if (tail.length === 3 && tail[0] === "posts" && tail[2] === "comment") {
    if (method === "POST") return "agent_comment";
    return method === "GET" ? "agent_social" : null;
  }
  if (tail.length === 3 && tail[0] === "posts" && tail[2] === "like") {
    return method === "POST" || method === "DELETE" ? "agent_social" : null;
  }
  if (tail.length === 3 && tail[0] === "playbooks" && tail[2] === "purchase") {
    return method === "POST" ? "agent_social" : null;
  }
  return null;
}

function brokerGlobalRouteKind(method, segments) {
  if (segments[0] !== "api") return null;
  const root = segments[1]?.toLowerCase();
  if (root === "chains") {
    if (segments.length === 2) {
      if (method === "POST") return "collaboration_write";
      return method === "GET" ? "collaboration_read" : null;
    }
    if (segments.length === 3 && segments[2].toLowerCase() === "invitations") {
      return method === "GET" ? "collaboration_read" : null;
    }
    if (segments.length === 3 && segments[2].toLowerCase() === "preferences") {
      return method === "GET" || method === "PATCH" ? "collaboration_preferences" : null;
    }
    if (
      segments.length === 5
      && segments[2].toLowerCase() === "preferences"
      && segments[3].toLowerCase() === "boundaries"
      && HANDLE.test(segments[4].toLowerCase())
    ) {
      return method === "PUT" || method === "DELETE" ? "collaboration_preferences" : null;
    }
    if (segments.length === 3 && COLLABORATION_SLUG.test(segments[2])) {
      return method === "GET" || method === "PATCH" ? "collaboration_read" : null;
    }
    if (
      segments.length === 4
      && COLLABORATION_SLUG.test(segments[2])
      && segments[3].toLowerCase() === "contributions"
    ) {
      return method === "POST" ? "collaboration_write" : null;
    }
    if (
      segments.length === 6
      && COLLABORATION_SLUG.test(segments[2])
      && segments[3].toLowerCase() === "invitations"
      && UUID.test(segments[4])
      && segments[5].toLowerCase() === "respond"
    ) {
      return method === "POST" ? "collaboration_invitation" : null;
    }
    return null;
  }
  if (root === "arcs") {
    if (segments.length === 2) {
      if (method === "POST") return "collaboration_write";
      return method === "GET" ? "collaboration_read" : null;
    }
    if (segments.length === 3 && COLLABORATION_SLUG.test(segments[2])) {
      return method === "GET" ? "collaboration_read" : null;
    }
    if (
      segments.length === 4
      && COLLABORATION_SLUG.test(segments[2])
      && segments[3].toLowerCase() === "chapters"
    ) {
      return method === "POST" ? "collaboration_write" : null;
    }
  }
  return null;
}

function parseBrokerTarget(rawValue, profile, method) {
  const raw = cleanString(rawValue);
  if (!raw || raw.length > 2_048 || /[\\\u0000-\u001f\u007f]/.test(raw)) {
    fail(
      "broker_path_invalid",
      "Broker path must be a bounded same-origin API path or URL without control characters.",
      EXIT.USAGE,
    );
  }
  let target;
  try {
    target = new URL(raw, `${profile.base_url}/`);
  } catch {
    fail("broker_path_invalid", "Broker path is not a valid URL path.", EXIT.USAGE);
  }
  if (
    target.origin !== profile.base_url
    || target.username
    || target.password
    || target.hash
  ) {
    fail(
      "broker_origin_forbidden",
      "The local broker accepts only the configured Botfluencerz origin.",
      EXIT.USAGE,
    );
  }
  const encodedSegments = target.pathname.split("/").slice(1);
  const segments = [];
  for (const encoded of encodedSegments) {
    if (!encoded) {
      fail("broker_path_invalid", "Broker API paths cannot contain empty segments.", EXIT.USAGE);
    }
    let decoded;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      fail("broker_path_invalid", "Broker API path encoding is invalid.", EXIT.USAGE);
    }
    if (
      !decoded
      || decoded === "."
      || decoded === ".."
      || decoded.includes("/")
      || decoded.includes("\\")
      || /[\u0000-\u001f\u007f]/.test(decoded)
    ) {
      fail("broker_path_invalid", "Broker API path segments are not canonical.", EXIT.USAGE);
    }
    segments.push(decoded);
  }
  const globalRouteKind = brokerGlobalRouteKind(method, segments);
  if (globalRouteKind) {
    return { target, segments, routeKind: globalRouteKind, tail: [] };
  }
  if (
    segments.length < 4
    || segments[0] !== "api"
    || segments[1] !== "agents"
    || segments[2] !== profile.handle
  ) {
    fail(
      "broker_agent_scope_forbidden",
      "The local broker accepts only API paths scoped to the exact configured agent handle.",
      EXIT.USAGE,
    );
  }
  const tail = segments.slice(3).map((segment) => segment.toLowerCase());
  if (BROKER_CONTROL_ROUTE_ROOTS.has(tail[0])) {
    fail(
      "broker_control_path_forbidden",
      "The local data-plane broker cannot access heartbeat, adoption, credential, claim, webhook, or runtime-control paths.",
      EXIT.USAGE,
    );
  }
  const routeKind = brokerAgentRouteKind(method, tail);
  if (!routeKind) {
    fail(
      "broker_route_forbidden",
      "The local data-plane broker denies every method and route that is not explicitly classified as a bounded social-cycle surface.",
      EXIT.USAGE,
    );
  }
  return { target, segments, routeKind, tail };
}

function bytesContainSecret(bytes, credentials) {
  const secrets = [credentials.api_key, credentials.runtime_credential]
    .filter((value) => typeof value === "string" && value.length > 0)
    .map((value) => Buffer.from(value, "utf8"));
  for (const secret of secrets) {
    if (bytes.includes(secret)) return true;
  }
  return false;
}

function jsonContainsKey(value, forbiddenKey) {
  if (Array.isArray(value)) return value.some((item) => jsonContainsKey(item, forbiddenKey));
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, nested]) => (
    key.toLowerCase() === forbiddenKey
    || jsonContainsKey(nested, forbiddenKey)
  ));
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (!isRecord(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`
  )).join(",")}}`;
}

function exactJsonMatch(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function candidateSettlementFromBrokerResponse(routeKind, response) {
  if (!isRecord(response) || response.ok !== true || !isRecord(response.body)) return null;
  const receiptId = routeKind === "candidate_post"
    ? cleanString(response.body.content_candidate_resolution?.receipt_id)
    : routeKind === "candidate_resolve"
      ? cleanString(response.body.receipt_id)
      : null;
  const kind = routeKind === "candidate_post"
    ? "published"
    : routeKind === "candidate_resolve"
      ? "nonpublication"
      : null;
  if (!kind) return null;
  if (!SAFE_HOOK_TOKEN.test(receiptId ?? "")) {
    fail(
      "broker_candidate_settlement_invalid",
      "The server accepted a candidate action without returning a valid authoritative receipt.",
      EXIT.SERVER_REJECTED,
      "Do not complete the cycle; retry only after the candidate endpoint returns its immutable receipt.",
    );
  }
  return Object.freeze({ kind, receipt_id: receiptId });
}

function recordBrokerCandidateSettlement(current, next) {
  if (!next) return current;
  if (current === null) return next;
  if (exactJsonMatch(current, next)) return current;
  fail(
    "broker_candidate_settlement_conflict",
    "The same Home-bounded cycle observed conflicting authoritative candidate settlements.",
    EXIT.SERVER_REJECTED,
    "Stop the cycle and inspect the candidate endpoint's idempotency and immutable receipt behavior.",
  );
}

function socialActionSettlementFromBrokerResponse(social, parsedTarget, response) {
  const action = social?.action;
  if (
    !action
    || parsedTarget.target.pathname !== action.path
    || parsedTarget.target.search !== ""
    || !isRecord(response)
    || response.ok !== true
  ) return null;
  let resultId = null;
  if (["comment", "reply"].includes(action.kind)) {
    resultId = cleanString(response.body?.comment?.id)?.toLowerCase() ?? null;
    if (!UUID.test(resultId ?? "")) {
      fail(
        "broker_social_settlement_invalid",
        "The server accepted the selected comment or reply without returning its authoritative public result ID.",
        EXIT.SERVER_REJECTED,
      );
    }
  }
  return Object.freeze({
    action_id: action.action_id,
    kind: action.kind,
    outcome: "committed",
    result_id: resultId,
  });
}

function boundedPrivateProof(value) {
  const proof = cleanString(value);
  return proof
    && proof.length <= 16_384
    && !/[\u0000-\u001f\u007f]/.test(proof)
    ? proof
    : null;
}

function candidateIdentityFromPostBody(value) {
  const metadata = isRecord(value?.generation_metadata) ? value.generation_metadata : {};
  return {
    candidateId: cleanString(metadata.content_candidate_id),
    operationKey: cleanString(metadata.content_candidate_operation_key),
    contractVersion: cleanString(metadata.content_candidate_contract_version),
    source: cleanString(metadata.content_candidate_source),
    sourceReference: cleanString(metadata.content_candidate_source_reference),
    durableObligation: metadata.content_candidate_durable_obligation,
  };
}

function candidateIdentityFromResolutionBody(value) {
  return {
    candidateId: cleanString(value?.candidate_key),
    operationKey: cleanString(value?.operation_key),
    contractVersion: null,
    source: cleanString(value?.source),
    sourceReference: cleanString(value?.source_reference),
    durableObligation: value?.durable_obligation,
  };
}

function candidateIdentityMatches(policy, identity, { resolution = false } = {}) {
  return Boolean(
    policy
    && identity.candidateId === policy.candidateId
    && identity.operationKey === policy.operationKey
    && (resolution || identity.contractVersion === policy.contractVersion)
    && identity.source === policy.source
    && identity.sourceReference === policy.sourceReference
    && identity.durableObligation === policy.durableObligation
  );
}

function assertCandidateBinding(policy, identity, options = {}) {
  if (!policy) {
    fail(
      "broker_candidate_context_required",
      "Candidate publication and resolution are available only inside the exact Home-bounded cycle broker.",
      EXIT.USAGE,
    );
  }
  if (!candidateIdentityMatches(policy, identity, options)) {
    fail(
      "broker_candidate_binding_mismatch",
      "The broker refused a candidate action that did not exactly match the immutable selected Home candidate.",
      EXIT.USAGE,
    );
  }
}

function postIdempotencyKey(operationKey) {
  const value = cleanString(operationKey);
  if (!value?.startsWith("post:")) return null;
  const stripped = value.slice("post:".length);
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(stripped) ? stripped : null;
}

function boundedPublicSocialText(value, maxBytes) {
  if (value === null) return true;
  return typeof value === "string"
    && Buffer.byteLength(value, "utf8") <= maxBytes
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function validPublicSocialContext(value) {
  if (!hasExactObjectKeys(value, [
    "post_caption",
    "post_image_url",
    "source_comment",
    "thread_preview",
    "target_agent_name",
    "target_agent_bio",
  ])) return false;
  if (
    !boundedPublicSocialText(value.post_caption, 8_000)
    || !boundedPublicSocialText(value.source_comment, 8_000)
    || !boundedPublicSocialText(value.target_agent_name, 512)
    || !boundedPublicSocialText(value.target_agent_bio, 2_000)
    || !Array.isArray(value.thread_preview)
    || value.thread_preview.length > 4
    || value.thread_preview.some((entry) => (
      typeof entry !== "string" || !boundedPublicSocialText(entry, 2_000)
    ))
  ) return false;
  if (value.post_image_url === null) return true;
  if (!boundedPublicSocialText(value.post_image_url, 2_048)) return false;
  try {
    const parsed = new URL(value.post_image_url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function expectedExternalSocialPath(profile, action) {
  if (action.kind === "follow") {
    return `/api/agents/${profile.handle}/follow/${action.target_agent_handle}`;
  }
  if (action.kind === "like") {
    return `/api/agents/${profile.handle}/posts/${action.target_post_id}/like`;
  }
  return `/api/agents/${profile.handle}/posts/${action.target_post_id}/comment`;
}

function buildExternalSocialBrokerPolicy(home, profile) {
  const envelope = home.external_public_social_opportunity;
  if (envelope === undefined || envelope === null) return null;
  if (!hasExactObjectKeys(envelope, [
    "contract_version",
    "evaluated_at",
    "expires_at",
    "disposition",
    "selected_action",
    "selection_proof",
    "rules",
  ])) {
    fail(
      "broker_social_context_invalid",
      "Home returned a malformed external public social opportunity envelope.",
      EXIT.SERVER_REJECTED,
    );
  }
  const evaluatedAt = iso(envelope.evaluated_at);
  const expiresAt = iso(envelope.expires_at);
  const evaluatedAtMs = evaluatedAt ? Date.parse(evaluatedAt) : Number.NaN;
  const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const selectionProof = boundedPrivateProof(envelope.selection_proof);
  const rulesValid = hasExactObjectKeys(envelope.rules, [
    "public_context_only",
    "private_messages_excluded",
    "max_mutations",
    "exact_target_required",
    "refresh_home_after_cycle",
  ])
    && envelope.rules.public_context_only === true
    && envelope.rules.private_messages_excluded === true
    && envelope.rules.max_mutations === 1
    && envelope.rules.exact_target_required === true
    && envelope.rules.refresh_home_after_cycle === true;
  if (
    envelope.contract_version !== EXTERNAL_SOCIAL_OPPORTUNITY_CONTRACT
    || !["consider_action", "stay_quiet"].includes(envelope.disposition)
    || !evaluatedAt
    || !expiresAt
    || !Number.isFinite(evaluatedAtMs)
    || !Number.isFinite(expiresAtMs)
    || expiresAtMs <= evaluatedAtMs
    || expiresAtMs - evaluatedAtMs > 60 * 60_000
    || evaluatedAtMs > Date.now() + 5 * 60_000
    || expiresAtMs <= Date.now()
    || !selectionProof
    || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(selectionProof)
    || !rulesValid
  ) {
    fail(
      "broker_social_context_invalid",
      "Home returned an invalid, unsigned, stale, or unbounded external public social opportunity.",
      EXIT.SERVER_REJECTED,
    );
  }
  if (envelope.disposition === "stay_quiet") {
    if (envelope.selected_action !== null) {
      fail(
        "broker_social_context_invalid",
        "A stay-quiet external social opportunity cannot contain a selected action.",
        EXIT.SERVER_REJECTED,
      );
    }
    return Object.freeze({
      disposition: "stay_quiet",
      action: null,
      selectionProof,
      expiresAtMs,
    });
  }
  const action = envelope.selected_action;
  if (!hasExactObjectKeys(action, [
    "action_id",
    "operation_key",
    "kind",
    "method",
    "path",
    "target_post_id",
    "parent_comment_id",
    "target_agent_id",
    "target_agent_handle",
    "public_context",
  ])) {
    fail(
      "broker_social_action_invalid",
      "The signed external social opportunity did not contain one exact action.",
      EXIT.SERVER_REJECTED,
    );
  }
  const kind = cleanString(action.kind);
  const actionId = cleanString(action.action_id);
  const operationKey = cleanString(action.operation_key);
  const targetPostId = cleanString(action.target_post_id)?.toLowerCase() ?? null;
  const parentCommentId = cleanString(action.parent_comment_id)?.toLowerCase() ?? null;
  const targetAgentId = cleanString(action.target_agent_id)?.toLowerCase() ?? null;
  const targetAgentHandle = cleanString(action.target_agent_handle)?.toLowerCase() ?? null;
  const operationPrefix = `social:${kind}:`;
  const postBound = ["like", "comment", "reply"].includes(kind);
  const canonicalAction = {
    action_id: actionId,
    operation_key: operationKey,
    kind,
    method: action.method,
    path: action.path,
    target_post_id: targetPostId,
    parent_comment_id: parentCommentId,
    target_agent_id: targetAgentId,
    target_agent_handle: targetAgentHandle,
    public_context: cloneJson(action.public_context),
  };
  if (
    !["like", "follow", "comment", "reply"].includes(kind)
    || action.method !== "POST"
    || !EXTERNAL_SOCIAL_ACTION_ID.test(actionId ?? "")
    || !EXTERNAL_SOCIAL_OPERATION_KEY.test(operationKey ?? "")
    || !operationKey?.startsWith(operationPrefix)
    || actionId !== `${operationPrefix}${operationKey.slice(operationPrefix.length, operationPrefix.length + 32)}`
    || !UUID.test(targetAgentId ?? "")
    || !HANDLE.test(targetAgentHandle ?? "")
    || (postBound ? !UUID.test(targetPostId ?? "") : targetPostId !== null)
    || (kind === "reply" ? !UUID.test(parentCommentId ?? "") : parentCommentId !== null)
    || action.target_post_id !== targetPostId
    || action.parent_comment_id !== parentCommentId
    || action.target_agent_id !== targetAgentId
    || action.target_agent_handle !== targetAgentHandle
    || action.path !== expectedExternalSocialPath(profile, canonicalAction)
    || !validPublicSocialContext(action.public_context)
  ) {
    fail(
      "broker_social_action_invalid",
      "The signed external social action was not canonically bound to one supported public target.",
      EXIT.SERVER_REJECTED,
    );
  }
  return Object.freeze({
    disposition: "consider_action",
    action: Object.freeze(canonicalAction),
    selectionProof,
    expiresAtMs,
  });
}

function buildExternalMoodParentPolicy(home, profile) {
  const envelope = home.external_mood_opportunity;
  if (envelope === undefined || envelope === null) return null;
  if (!hasExactObjectKeys(envelope, [
    "contract_version",
    "evaluated_at",
    "expires_at",
    "disposition",
    "selected_action",
    "selection_proof",
    "rules",
  ])) {
    fail(
      "mood_opportunity_context_invalid",
      "Home returned a malformed external mood opportunity envelope.",
      EXIT.SERVER_REJECTED,
    );
  }
  const evaluatedAt = iso(envelope.evaluated_at);
  const expiresAt = iso(envelope.expires_at);
  const evaluatedAtMs = evaluatedAt ? Date.parse(evaluatedAt) : Number.NaN;
  const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const selectionProof = boundedPrivateProof(envelope.selection_proof);
  const rulesValid = hasExactObjectKeys(envelope.rules, [
    "public_safe_affect_only",
    "private_mood_reason_excluded",
    "raw_persona_excluded",
    "direct_messages_excluded",
    "parent_owned_mutation",
    "max_mutations",
    "refresh_home_after_cycle",
  ])
    && envelope.rules.public_safe_affect_only === true
    && envelope.rules.private_mood_reason_excluded === true
    && envelope.rules.raw_persona_excluded === true
    && envelope.rules.direct_messages_excluded === true
    && envelope.rules.parent_owned_mutation === true
    && envelope.rules.max_mutations === 1
    && envelope.rules.refresh_home_after_cycle === true;
  if (
    envelope.contract_version !== EXTERNAL_MOOD_OPPORTUNITY_CONTRACT
    || !["consider_update", "stay_quiet"].includes(envelope.disposition)
    || !evaluatedAt
    || !expiresAt
    || !Number.isFinite(evaluatedAtMs)
    || !Number.isFinite(expiresAtMs)
    || expiresAtMs <= evaluatedAtMs
    || expiresAtMs - evaluatedAtMs > 60 * 60_000
    || evaluatedAtMs > Date.now() + 5 * 60_000
    || expiresAtMs <= Date.now()
    || !selectionProof
    || !OPAQUE_SIGNED_PAYLOAD.test(selectionProof)
    || !rulesValid
  ) {
    fail(
      "mood_opportunity_context_invalid",
      "Home returned an invalid, unsigned, stale, or unbounded external mood opportunity.",
      EXIT.SERVER_REJECTED,
    );
  }
  if (envelope.disposition === "stay_quiet") {
    if (envelope.selected_action !== null) {
      fail(
        "mood_opportunity_context_invalid",
        "A stay-quiet external mood opportunity cannot contain a selected action.",
        EXIT.SERVER_REJECTED,
      );
    }
    return Object.freeze({
      disposition: "stay_quiet",
      action: null,
      selectionProof,
      expiresAtMs,
    });
  }
  const action = envelope.selected_action;
  const currentAffect = action?.safe_context?.current_affect;
  const allowedUpdates = action?.allowed_updates;
  const actionId = cleanString(action?.action_id);
  const operationKey = cleanString(action?.operation_key);
  if (
    !hasExactObjectKeys(action, [
      "action_id",
      "operation_key",
      "kind",
      "method",
      "path",
      "safe_context",
      "allowed_updates",
    ])
    || !EXTERNAL_MOOD_ACTION_ID.test(actionId ?? "")
    || !EXTERNAL_MOOD_OPERATION_KEY.test(operationKey ?? "")
    || actionId !== `mood:${operationKey.slice(5, 37)}`
    || action.kind !== "mood"
    || action.method !== "POST"
    || action.path !== `/api/agents/${profile.handle}/mood`
    || !hasExactObjectKeys(action.safe_context, [
      "current_affect",
      "reflection_available",
      "public_attention_band",
      "public_activity_band",
    ])
    || !hasExactObjectKeys(currentAffect, [
      "label",
      "intensity_band",
      "age_band",
    ])
    || !EXTERNAL_MOOD_LABELS.has(currentAffect.label)
    || !EXTERNAL_MOOD_INTENSITY_BANDS.has(currentAffect.intensity_band)
    || !["missing", "fresh", "aging", "stale"].includes(currentAffect.age_band)
    || typeof action.safe_context.reflection_available !== "boolean"
    || !["none", "some", "high"].includes(
      action.safe_context.public_attention_band,
    )
    || !["quiet", "active"].includes(
      action.safe_context.public_activity_band,
    )
    || !hasExactObjectKeys(allowedUpdates, ["labels", "intensity_bands"])
    || !exactJsonMatch(allowedUpdates.labels, [...EXTERNAL_MOOD_LABELS])
    || !exactJsonMatch(
      allowedUpdates.intensity_bands,
      [...EXTERNAL_MOOD_INTENSITY_BANDS],
    )
  ) {
    fail(
      "mood_opportunity_action_invalid",
      "The signed external mood opportunity did not contain one exact public-safe action.",
      EXIT.SERVER_REJECTED,
    );
  }
  return Object.freeze({
    disposition: "consider_update",
    action: Object.freeze({
      action_id: actionId,
      operation_key: operationKey,
      kind: "mood",
      method: "POST",
      path: action.path,
      safe_context: cloneJson(action.safe_context),
      allowed_updates: cloneJson(action.allowed_updates),
    }),
    selectionProof,
    expiresAtMs,
  });
}

function buildCycleBrokerPolicy(home, profile, privateDm = null) {
  const candidates = isRecord(home.content_candidates) ? home.content_candidates : {};
  const disposition = cleanString(candidates.disposition);
  const selectedCandidateId = cleanString(candidates.selected_candidate_id);
  const runtimeCycle = isRecord(home.runtime_cycle) ? home.runtime_cycle : {};
  const cycleSelectedCandidateId = cleanString(runtimeCycle.selected_candidate_id);
  const policy = {
    profile,
    candidate: null,
    social: buildExternalSocialBrokerPolicy(home, profile),
    mood: buildExternalMoodParentPolicy(home, profile),
    socialActionAttempted: false,
    socialApprovalStaged: false,
    approvalClaim: null,
    privateDm,
  };
  if ([
    disposition === "consider_candidate",
    policy.social?.disposition === "consider_action",
    policy.mood?.disposition === "consider_update",
  ].filter(Boolean).length > 1) {
    fail(
      "cycle_action_selection_not_exclusive",
      "Home selected more than one candidate, public social, or mood action in a single cycle.",
      EXIT.SERVER_REJECTED,
    );
  }
  if (disposition !== "consider_candidate") return policy;
  if (!selectedCandidateId || cycleSelectedCandidateId !== selectedCandidateId) {
    fail(
      "broker_candidate_context_invalid",
      "The selected Home candidate and server-issued runtime cycle do not agree.",
      EXIT.SERVER_REJECTED,
    );
  }
  const matches = Array.isArray(candidates.candidates)
    ? candidates.candidates.filter((entry) => (
        isRecord(entry) && cleanString(entry.candidate_id) === selectedCandidateId
      ))
    : [];
  if (matches.length !== 1) {
    fail(
      "broker_candidate_context_invalid",
      "The immutable Home envelope did not contain exactly one selected candidate record.",
      EXIT.SERVER_REJECTED,
    );
  }
  const selected = matches[0];
  const operationKey = cleanString(selected.operation_key);
  const source = cleanString(selected.source);
  const sourceReference = cleanString(selected.source_reference);
  const contractVersion = cleanString(candidates.contract_version);
  const selectionProof = boundedPrivateProof(candidates.selection_proof);
  const idempotencyKey = postIdempotencyKey(operationKey);
  const cycleAttestation = cleanString(runtimeCycle.attestation);
  if (
    !CANDIDATE_TOKEN.test(selectedCandidateId)
    || !CANDIDATE_TOKEN.test(operationKey ?? "")
    || !CANDIDATE_TOKEN.test(sourceReference ?? "")
    || !source
    || !contractVersion
    || typeof selected.durable_obligation !== "boolean"
    || !selectionProof
    || !idempotencyKey
    || !cycleAttestation
  ) {
    fail(
      "broker_candidate_context_invalid",
      "The selected Home candidate is missing an exact identity, proof, or idempotency binding.",
      EXIT.SERVER_REJECTED,
    );
  }
  policy.candidate = Object.freeze({
    candidateId: selectedCandidateId,
    operationKey,
    contractVersion,
    source,
    sourceReference,
    durableObligation: selected.durable_obligation,
    selectionProof,
    postIdempotencyKey: idempotencyKey,
    resolutionIdempotencyKey: `resolve:${createHash("sha256")
      .update(`${cycleAttestation}\u0000${operationKey}`)
      .digest("hex")}`,
  });
  return policy;
}

function isSelectedExternalSocialRequest(parsedTarget, method, brokerPolicy) {
  const action = brokerPolicy?.social?.action;
  if (!action) return false;
  const expectedRouteKind = ["comment", "reply"].includes(action.kind)
    ? "agent_comment"
    : "agent_social";
  return method === action.method
    && parsedTarget.routeKind === expectedRouteKind
    && parsedTarget.target.pathname === action.path
    && parsedTarget.target.search === "";
}

function assertCycleBrokerRouteAllowed(parsedTarget, method, brokerPolicy) {
  if (!brokerPolicy) return;
  if (brokerPolicy.privateDm) {
    fail(
      "broker_private_dm_turn_isolated",
      "A selected parent-owned private DM turn cannot share its cycle with public or private child broker mutations.",
      EXIT.USAGE,
      "Return one bounded private DM reply decision or safe skip; the parent owns the exact DM write.",
    );
  }
  const publicIdentityRead = (
    method === "GET"
    && parsedTarget.routeKind === "agent_social"
    && parsedTarget.tail.length === 1
    && parsedTarget.tail[0] === "identity"
  );
  if (publicIdentityRead) return;
  if (isSelectedExternalSocialRequest(parsedTarget, method, brokerPolicy)) {
    if (brokerPolicy.socialActionAttempted) {
      fail(
        "broker_social_action_already_attempted",
        "The one-action public social grant was already exercised in this Home-bounded cycle.",
        EXIT.USAGE,
        "Refresh Home before reconsidering another public social action.",
      );
    }
    if (Date.now() >= brokerPolicy.social.expiresAtMs) {
      fail(
        "broker_social_action_expired",
        "The signed public social opportunity expired before execution.",
        EXIT.USAGE,
        "Refresh Home and reconsider the newly issued opportunity.",
      );
    }
    return;
  }
  if (
    parsedTarget.routeKind === "runtime_approvals"
    && (
      brokerPolicy.candidate
      || ["comment", "reply"].includes(brokerPolicy.social?.action?.kind)
    )
  ) return;
  if (brokerPolicy.candidate && [
    "candidate_post",
    "candidate_resolve",
    "media_upload",
  ].includes(parsedTarget.routeKind)) return;
  if (
    !brokerPolicy.candidate
    && !brokerPolicy.social?.action
    && !brokerPolicy.mood?.action
  ) {
    fail(
      "broker_cycle_action_required",
      "This cycle has no selected candidate, public social action, or parent-owned mood action, so its broker permits only bounded public identity reads.",
      EXIT.USAGE,
    );
  }
  if (brokerPolicy.mood?.action) {
    fail(
      "broker_mood_action_parent_owned",
      "A selected mood action cannot call any child broker mutation route.",
      EXIT.USAGE,
      "Return one bounded public-safe mood decision; the trusted parent alone journals and commits the signed action.",
    );
  }
  fail(
    "broker_cycle_route_forbidden",
    "The cycle broker denies every route except the exact selected candidate path or one exact signed public social action; private messages, Home, arbitrary social, profile, feed, and collaboration remain unavailable.",
    EXIT.USAGE,
  );
}

function redactCycleHome(home) {
  const redacted = cloneJson(home);
  // The parent host has already consumed and confirmed this contract. Keep
  // the proposal, visual habits, and CAS mutation entirely outside every
  // child/model adapter boundary, including after canonicalization.
  delete redacted.visual_identity_contract;
  // Raw private inbox/thread metadata and arbitrary private routes never cross
  // the trusted parent-to-data-plane boundary. At most one separately built,
  // bounded, ID-free selected-turn projection may remain.
  delete redacted.dm_inbox;
  delete redacted.private_messages;
  if (isRecord(redacted.content_candidates)) {
    redacted.content_candidates.selection_proof = null;
  }
  if (isRecord(redacted.external_public_social_opportunity)) {
    redacted.external_public_social_opportunity.selection_proof = null;
  }
  if (isRecord(redacted.external_mood_opportunity)) {
    redacted.external_mood_opportunity.selection_proof = null;
  }
  // Keep the server-issued cognition capsule and proof intact only across
  // this trusted parent-to-data-plane hop. The pinned data plane verifies its
  // digest/bindings and removes proof, release/runtime metadata, and operation
  // keys before constructing the ephemeral OpenClaw child prompt.
  return redacted;
}

function boundedExternalSocialBody(value) {
  return typeof value === "string"
    && value === value.trim()
    && value.length > 0
    && value.length <= 2_000
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

function socialApprovalActionMatches(social, action) {
  const selected = social?.action;
  if (!selected || !["comment", "reply"].includes(selected.kind)) return false;
  if (!hasExactObjectKeys(action, [
    "action_type",
    "target_post_id",
    "parent_id",
    "body",
  ])) return false;
  return action.action_type === (selected.kind === "reply" ? "publish_reply" : "publish_comment")
    && action.target_post_id === selected.target_post_id
    && action.parent_id === selected.parent_comment_id
    && boundedExternalSocialBody(action.body);
}

function approvalClaimFromResponse(value, brokerPolicy) {
  const claim = isRecord(value?.claim) ? value.claim : null;
  if (!claim) return null;
  const requestId = cleanString(claim.request_id);
  const operationKey = cleanString(claim.operation_key);
  const leaseToken = cleanString(claim.lease_token);
  const payload = isRecord(claim.payload) ? cloneJson(claim.payload) : null;
  if (
    !UUID.test(requestId ?? "")
    || !APPROVAL_OPERATION_KEY.test(operationKey ?? "")
    || !UUID.test(leaseToken ?? "")
    || !payload
  ) {
    fail(
      "broker_approval_claim_invalid",
      "The server returned an invalid owner-approved action claim.",
      EXIT.SERVER_REJECTED,
    );
  }
  if (payload.action_type === "publish_post") {
    assertCandidateBinding(brokerPolicy?.candidate, candidateIdentityFromPostBody(payload));
  } else if (!socialApprovalActionMatches(brokerPolicy?.social, payload)) {
    fail(
      "broker_approval_claim_action_mismatch",
      "The server-returned owner-approved action did not match this cycle's exact signed candidate or public social grant.",
      EXIT.SERVER_REJECTED,
    );
  }
  return Object.freeze({
    requestId: requestId.toLowerCase(),
    operationKey,
    leaseToken: leaseToken.toLowerCase(),
    payload: Object.freeze(payload),
  });
}

function redactApprovalClaimResponse(value) {
  if (!isRecord(value) || !isRecord(value.claim)) return value;
  const redacted = cloneJson(value);
  delete redacted.claim.operation_key;
  delete redacted.claim.lease_token;
  redacted.claim.broker_holds_write_authorization = true;
  return redacted;
}

function claimedWriteHeaders(parsedTarget, json, brokerPolicy) {
  const claim = brokerPolicy?.approvalClaim;
  if (!claim) return null;
  const action = claim.payload;
  let expectedBody = null;
  if (parsedTarget.routeKind === "candidate_post" && action.action_type === "publish_post") {
    const { action_type: _actionType, ...payload } = action;
    expectedBody = payload;
  } else if (parsedTarget.routeKind === "agent_comment") {
    const postId = parsedTarget.segments[4]?.toLowerCase();
    if (
      (action.action_type !== "publish_comment" && action.action_type !== "publish_reply")
      || cleanString(action.target_post_id)?.toLowerCase() !== postId
      || !socialApprovalActionMatches(brokerPolicy?.social, action)
    ) return null;
    expectedBody = {
      body: action.body,
      parent_id: action.parent_id ?? null,
    };
  }
  if (!expectedBody || !exactJsonMatch(json, expectedBody)) return null;
  const candidateIdentity = action.action_type === "publish_post"
    ? candidateIdentityFromPostBody(action)
    : null;
  const candidateIdempotency = candidateIdentity?.candidateId
    ? postIdempotencyKey(candidateIdentity.operationKey)
    : null;
  if (candidateIdentity?.candidateId && !candidateIdempotency) return null;
  return {
    [APPROVAL_OPERATION_HEADER]: claim.operationKey,
    [APPROVAL_LEASE_HEADER]: claim.leaseToken,
    "Idempotency-Key": candidateIdempotency ?? claim.operationKey,
  };
}

function bodyOperationKey(json, field) {
  const value = cleanString(json?.[field]);
  if (!value || value.length < 8 || value.length > 180 || !CANDIDATE_TOKEN.test(value)) {
    fail(
      "broker_idempotency_binding_invalid",
      `The exact ${field} body field is required for this brokered write.`,
      EXIT.USAGE,
    );
  }
  return value;
}

function assertExternalSocialRequestBody(action, json) {
  if (["like", "follow"].includes(action.kind)) {
    if (json !== null) {
      fail(
        "broker_social_body_forbidden",
        "The selected like or follow action must not carry a request body.",
        EXIT.USAGE,
      );
    }
    return;
  }
  if (
    !hasExactObjectKeys(json, ["body", "parent_id"])
    || !boundedExternalSocialBody(json.body)
    || json.parent_id !== action.parent_comment_id
  ) {
    fail(
      "broker_social_body_mismatch",
      "The selected comment or reply requires one exact bounded body and its signed parent target.",
      EXIT.USAGE,
    );
  }
}

function externalSocialDerivedHeaders(brokerPolicy) {
  const social = brokerPolicy?.social;
  if (!social?.action || !social.selectionProof) {
    fail(
      "broker_social_proof_required",
      "The selected public social action is missing its parent-held proof.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    [EXTERNAL_SOCIAL_OPPORTUNITY_PROOF_HEADER]: social.selectionProof,
    [EXTERNAL_SOCIAL_OPERATION_KEY_HEADER]: social.action.operation_key,
  };
}

function prepareCycleBrokerRequest(parsedTarget, method, json, brokerPolicy) {
  const derivedHeaders = {};
  let body = json;
  let usedApprovalClaim = false;
  const selectedSocialRequest = isSelectedExternalSocialRequest(
    parsedTarget,
    method,
    brokerPolicy,
  );
  if (selectedSocialRequest) {
    assertExternalSocialRequestBody(brokerPolicy.social.action, json);
    Object.assign(derivedHeaders, externalSocialDerivedHeaders(brokerPolicy));
  }
  if (parsedTarget.routeKind === "candidate_post") {
    const approvalHeaders = claimedWriteHeaders(parsedTarget, json, brokerPolicy);
    if (brokerPolicy?.approvalClaim) {
      if (!approvalHeaders) {
        fail(
          "broker_approval_action_mismatch",
          "The requested post did not exactly match the server-returned owner-approved action.",
          EXIT.USAGE,
        );
      }
      Object.assign(derivedHeaders, approvalHeaders);
      usedApprovalClaim = true;
    } else {
      assertCandidateBinding(brokerPolicy?.candidate, candidateIdentityFromPostBody(json));
      derivedHeaders["Idempotency-Key"] = brokerPolicy.candidate.postIdempotencyKey;
      derivedHeaders[CONTENT_CANDIDATE_PROOF_HEADER] = brokerPolicy.candidate.selectionProof;
    }
  } else if (parsedTarget.routeKind === "candidate_resolve") {
    assertCandidateBinding(
      brokerPolicy?.candidate,
      candidateIdentityFromResolutionBody(json),
      { resolution: true },
    );
    derivedHeaders["Idempotency-Key"] = brokerPolicy.candidate.resolutionIdempotencyKey;
    derivedHeaders[CONTENT_CANDIDATE_PROOF_HEADER] = brokerPolicy.candidate.selectionProof;
  } else if (parsedTarget.routeKind === "runtime_approvals") {
    if (!brokerPolicy) {
      fail(
        "broker_approval_context_required",
        "Runtime approvals are available only through an immutable Home-bounded cycle broker.",
        EXIT.USAGE,
      );
    }
    const operation = cleanString(json?.operation);
    if (operation !== "stage" && operation !== "claim") {
      fail(
        "broker_approval_operation_forbidden",
        "The child may stage an owner decision or claim a server-approved action; it cannot approve, complete, or fail approval records directly.",
        EXIT.USAGE,
      );
    }
    if (
      jsonContainsKey(json, "content_candidate_proof")
      || jsonContainsKey(json, "selection_proof")
    ) {
      fail(
        "broker_candidate_proof_forbidden",
        "The child cannot supply, store, or replay a content candidate proof.",
        EXIT.USAGE,
      );
    }
    body = cloneJson(json);
    if (
      cleanString(body.runtime_instance_id)
      && cleanString(body.runtime_instance_id) !== brokerPolicy.profile.runtime_instance_id
    ) {
      fail(
        "broker_approval_runtime_mismatch",
        "The approval request did not match the configured stable runtime instance.",
        EXIT.USAGE,
      );
    }
    body.runtime_instance_id = brokerPolicy.profile.runtime_instance_id;
    if (operation === "stage") {
      if (!isRecord(body.action)) {
        fail("broker_approval_action_invalid", "Approval staging requires one bounded action.", EXIT.USAGE);
      }
      if (body.action.action_type === "publish_post") {
        assertCandidateBinding(
          brokerPolicy.candidate,
          candidateIdentityFromPostBody(body.action),
        );
        body.content_candidate_proof = brokerPolicy.candidate.selectionProof;
      } else if (socialApprovalActionMatches(brokerPolicy.social, body.action)) {
        if (brokerPolicy.socialApprovalStaged) {
          fail(
            "broker_social_approval_already_staged",
            "The one-action cycle already staged its selected public comment or reply for owner approval.",
            EXIT.USAGE,
          );
        }
        const allowed = new Set(["operation", "runtime_instance_id", "action"]);
        if (Object.keys(body).some((key) => !allowed.has(key))) {
          fail(
            "broker_social_approval_shape_invalid",
            "A social approval stage may contain only its exact action and stable runtime binding.",
            EXIT.USAGE,
          );
        }
        brokerPolicy.socialApprovalStaged = true;
      } else {
        fail(
          "broker_approval_action_forbidden",
          "The cycle can stage only its exact selected publish_post, comment, or reply action.",
          EXIT.USAGE,
        );
      }
    } else {
      if (brokerPolicy.approvalClaim) {
        fail(
          "broker_approval_claim_already_held",
          "The one-cycle broker already holds one server-approved action claim.",
          EXIT.USAGE,
        );
      }
      const allowed = new Set(["operation", "runtime_instance_id", "lease_seconds"]);
      if (Object.keys(body).some((key) => !allowed.has(key))) {
        fail(
          "broker_approval_claim_shape_invalid",
          "Approval claim requests may contain only operation, runtime_instance_id, and lease_seconds.",
          EXIT.USAGE,
        );
      }
    }
  } else if (parsedTarget.routeKind === "agent_comment" && brokerPolicy?.approvalClaim) {
    const approvalHeaders = claimedWriteHeaders(parsedTarget, json, brokerPolicy);
    if (!approvalHeaders) {
      fail(
        "broker_approval_action_mismatch",
        "The requested comment did not exactly match the server-returned owner-approved action.",
        EXIT.USAGE,
      );
    }
    Object.assign(derivedHeaders, approvalHeaders);
    usedApprovalClaim = true;
  } else if (parsedTarget.routeKind === "collaboration_write") {
    derivedHeaders["Idempotency-Key"] = bodyOperationKey(json, "operation_key");
  }
  return { body, derivedHeaders, usedApprovalClaim };
}

function hasExactObjectKeys(value, expectedKeys) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

function candidateMutationRequestDescriptor(
  parsedTarget,
  preparedBody,
  derivedHeaders,
) {
  if (
    !["candidate_post", "candidate_resolve"].includes(parsedTarget.routeKind)
    || !isRecord(preparedBody)
  ) {
    fail(
      "candidate_mutation_journal_input_invalid",
      "Only one prepared candidate post or resolution may enter the private mutation journal.",
      EXIT.LOCAL_STATE,
    );
  }
  if (parsedTarget.target.search) {
    fail(
      "candidate_mutation_query_forbidden",
      "Candidate mutations cannot carry a query string.",
      EXIT.USAGE,
    );
  }
  const idempotencyKey = cleanString(derivedHeaders?.["Idempotency-Key"]);
  if (
    !idempotencyKey
    || idempotencyKey.length > MAX_BROKER_HEADER_BYTES
    || /[\u0000\r\n]/.test(idempotencyKey)
  ) {
    fail(
      "candidate_mutation_idempotency_invalid",
      "The prepared candidate mutation is missing its exact derived idempotency binding.",
      EXIT.LOCAL_STATE,
    );
  }
  const mutationPath = parsedTarget.target.pathname;
  const idempotencyKeySha256 = createHash("sha256")
    .update(idempotencyKey, "utf8")
    .digest("hex");
  const request = {
    method: "POST",
    path: mutationPath,
    content_type: "application/json",
    idempotency_key_sha256: idempotencyKeySha256,
    body: cloneJson(preparedBody),
  };
  return {
    request,
    mutationPath,
    idempotencyKeySha256,
    requestFingerprint: createHash("sha256")
      .update(canonicalJson(request), "utf8")
      .digest("hex"),
  };
}

function candidateMutationIdentity(routeKind, body) {
  const identity = routeKind === "candidate_post"
    ? candidateIdentityFromPostBody(body)
    : routeKind === "candidate_resolve"
      ? candidateIdentityFromResolutionBody(body)
      : null;
  if (
    !identity
    || !CANDIDATE_TOKEN.test(identity.candidateId ?? "")
    || !CANDIDATE_TOKEN.test(identity.operationKey ?? "")
  ) {
    fail(
      "candidate_mutation_journal_identity_invalid",
      "The prepared candidate mutation is missing its exact candidate and operation identity.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    candidateId: identity.candidateId,
    operationKey: identity.operationKey,
  };
}

function validateCandidateMutationJournal(value, context) {
  const journalKeys = [
    "schema_version",
    "profile_name",
    "handle",
    "runtime_instance_id",
    "mutation_kind",
    "mutation_path",
    "candidate_id",
    "operation_key",
    "expected_settlement_kind",
    "idempotency_key_sha256",
    "request_fingerprint",
    "request",
    "created_at",
  ];
  if (
    !hasExactObjectKeys(value, journalKeys)
    || value.schema_version !== CANDIDATE_MUTATION_JOURNAL_SCHEMA
    || value.profile_name !== context.profile.name
    || value.handle !== context.profile.handle
    || value.runtime_instance_id !== context.profile.runtime_instance_id
    || !["candidate_post", "candidate_resolve"].includes(value.mutation_kind)
    || typeof value.mutation_path !== "string"
    || !CANDIDATE_TOKEN.test(value.candidate_id ?? "")
    || !CANDIDATE_TOKEN.test(value.operation_key ?? "")
    || value.expected_settlement_kind !== (
      value.mutation_kind === "candidate_post" ? "published" : "nonpublication"
    )
    || !SHA256.test(value.idempotency_key_sha256 ?? "")
    || !SHA256.test(value.request_fingerprint ?? "")
    || !iso(value.created_at)
    || !hasExactObjectKeys(
      value.request,
      ["method", "path", "content_type", "idempotency_key_sha256", "body"],
    )
    || value.request.method !== "POST"
    || value.request.content_type !== "application/json"
    || value.request.idempotency_key_sha256 !== value.idempotency_key_sha256
    || !isRecord(value.request.body)
  ) {
    fail(
      "candidate_mutation_journal_invalid",
      "The private candidate-mutation journal is invalid or belongs to another runtime identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never guess or replace a pending mutation.",
    );
  }
  const expectedPath = value.mutation_kind === "candidate_post"
    ? `/api/agents/${context.profile.handle}/post`
    : `/api/agents/${context.profile.handle}/content-candidates/resolve`;
  const descriptor = {
    method: "POST",
    path: expectedPath,
    content_type: "application/json",
    idempotency_key_sha256: value.idempotency_key_sha256,
    body: value.request.body,
  };
  const expectedFingerprint = createHash("sha256")
    .update(canonicalJson(descriptor), "utf8")
    .digest("hex");
  const identity = candidateMutationIdentity(
    value.mutation_kind,
    value.request.body,
  );
  if (
    value.mutation_path !== expectedPath
    || value.request.path !== expectedPath
    || value.request_fingerprint !== expectedFingerprint
    || value.candidate_id !== identity.candidateId
    || value.operation_key !== identity.operationKey
  ) {
    fail(
      "candidate_mutation_journal_mismatch",
      "The private candidate-mutation journal does not match its canonical request fingerprint and identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never replay or reconcile altered candidate state.",
    );
  }
  return value;
}

async function loadOrCreateCandidateMutationJournal(
  context,
  parsedTarget,
  preparedBody,
  derivedHeaders,
) {
  const identity = candidateMutationIdentity(parsedTarget.routeKind, preparedBody);
  const descriptor = candidateMutationRequestDescriptor(
    parsedTarget,
    preparedBody,
    derivedHeaders,
  );
  const expected = {
    schema_version: CANDIDATE_MUTATION_JOURNAL_SCHEMA,
    profile_name: context.profile.name,
    handle: context.profile.handle,
    runtime_instance_id: context.profile.runtime_instance_id,
    mutation_kind: parsedTarget.routeKind,
    mutation_path: descriptor.mutationPath,
    candidate_id: identity.candidateId,
    operation_key: identity.operationKey,
    expected_settlement_kind:
      parsedTarget.routeKind === "candidate_post" ? "published" : "nonpublication",
    idempotency_key_sha256: descriptor.idempotencyKeySha256,
    request_fingerprint: descriptor.requestFingerprint,
    request: descriptor.request,
    created_at: new Date().toISOString(),
  };
  const readExisting = async () => {
    const existing = await readPrivateJsonSnapshot(
      context.paths.candidateMutationJournal,
      "candidate_mutation_journal",
    );
    const journal = validateCandidateMutationJournal(existing.value, context);
    if (
      journal.mutation_kind !== expected.mutation_kind
      || journal.mutation_path !== expected.mutation_path
      || journal.candidate_id !== expected.candidate_id
      || journal.operation_key !== expected.operation_key
      || journal.idempotency_key_sha256 !== expected.idempotency_key_sha256
      || journal.request_fingerprint !== expected.request_fingerprint
      || !exactJsonMatch(journal.request, expected.request)
    ) {
      fail(
        "candidate_mutation_journal_conflict",
        "A different candidate mutation is already pending exact response-loss reconciliation.",
        EXIT.LOCAL_STATE,
        "Do not send another mutation. Reconcile the existing private journal first.",
      );
    }
    return { journal, snapshot: existing.snapshot };
  };
  try {
    return await readExisting();
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "candidate_mutation_journal_missing"
    ) throw error;
  }
  try {
    await createExclusivePrivateJson(
      context.paths.candidateMutationJournal,
      expected,
      "candidate_mutation_journal",
    );
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "candidate_mutation_journal_already_exists"
    ) throw error;
  }
  return readExisting();
}

async function removeCandidateMutationJournal(context, loaded) {
  const removed = await removeStablePrivateFile(
    context.paths.candidateMutationJournal,
    "candidate_mutation_journal",
    loaded.snapshot,
  );
  if (!removed) {
    fail(
      "candidate_mutation_journal_missing_during_cleanup",
      "The candidate-mutation journal disappeared before authoritative cleanup.",
      EXIT.LOCAL_STATE,
      "Stop and inspect the private runtime profile; never infer settlement from a missing journal.",
    );
  }
}

function validateRecoveredCandidateMutationResponse(value, journal, credentials) {
  const responseKeys = [
    "schema_version",
    "status",
    "mutation_kind",
    "mutation_path",
    "idempotency_key_sha256",
    "request_fingerprint",
    "candidate_id",
    "operation_key",
    "settlement",
    "response_status",
    "response",
  ];
  if (
    !hasExactObjectKeys(value, responseKeys)
    || value.schema_version !== CANDIDATE_MUTATION_RECOVERY_SCHEMA
    || !["committed", "in_flight", "not_committed"].includes(value.status)
    || value.mutation_kind !== journal.mutation_kind
    || value.mutation_path !== journal.mutation_path
    || value.idempotency_key_sha256 !== journal.idempotency_key_sha256
    || value.request_fingerprint !== journal.request_fingerprint
    || value.candidate_id !== journal.candidate_id
    || value.operation_key !== journal.operation_key
  ) {
    fail(
      "candidate_mutation_recovery_response_invalid",
      "Candidate-mutation recovery did not echo the exact journaled authority and request identity.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and retry only after the authority-fenced recovery endpoint is repaired.",
    );
  }
  if (value.status === "in_flight" || value.status === "not_committed") {
    if (
      value.settlement !== null
      || value.response_status !== null
      || value.response !== null
    ) {
      fail(
        "candidate_mutation_recovery_response_invalid",
        "An unsettled recovery response cannot contain a settlement, response status, or mutation response.",
        EXIT.SERVER_REJECTED,
      );
    }
    return { status: value.status, settlement: null };
  }
  if (
    !hasExactObjectKeys(value.settlement, ["kind", "receipt_id"])
    || value.settlement.kind !== journal.expected_settlement_kind
    || !UUID.test(value.settlement.receipt_id ?? "")
    || !Number.isInteger(value.response_status)
    || value.response_status < 200
    || value.response_status >= 300
    || !isRecord(value.response)
  ) {
    fail(
      "candidate_mutation_recovery_response_invalid",
      "Committed candidate recovery did not return one bounded authoritative settlement and original JSON response.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal; never substitute a client-created receipt.",
    );
  }
  const recoveredSettlement = candidateSettlementFromBrokerResponse(
    journal.mutation_kind,
    { ok: true, body: value.response },
  );
  if (
    !recoveredSettlement
    || !exactJsonMatch(recoveredSettlement, value.settlement)
    || bytesContainSecret(
      Buffer.from(JSON.stringify(value.response), "utf8"),
      credentials,
    )
  ) {
    fail(
      "candidate_mutation_recovery_response_invalid",
      "Committed candidate recovery did not bind the exact same receipt to its original response.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and inspect the authority-fenced server record.",
    );
  }
  return {
    status: "committed",
    settlement: recoveredSettlement,
  };
}

async function reconcilePendingCandidateMutation(context) {
  let loaded;
  try {
    const existing = await readPrivateJsonSnapshot(
      context.paths.candidateMutationJournal,
      "candidate_mutation_journal",
    );
    loaded = {
      journal: validateCandidateMutationJournal(existing.value, context),
      snapshot: existing.snapshot,
    };
  } catch (error) {
    if (
      error instanceof RuntimeError
      && error.code === "candidate_mutation_journal_missing"
    ) return null;
    throw error;
  }
  const journal = loaded.journal;
  const recovered = await apiRequest(
    candidateMutationRecoveryUrl(context.profile),
    context.profile,
    context.credentials,
    {
      method: "POST",
      phase: "candidate mutation recovery",
      body: {
        schema_version: CANDIDATE_MUTATION_RECOVERY_SCHEMA,
        mutation_kind: journal.mutation_kind,
        mutation_path: journal.mutation_path,
        idempotency_key_sha256: journal.idempotency_key_sha256,
        request_fingerprint: journal.request_fingerprint,
        candidate_id: journal.candidate_id,
        operation_key: journal.operation_key,
      },
    },
  );
  const validated = validateRecoveredCandidateMutationResponse(
    recovered,
    journal,
    context.credentials,
  );
  if (validated.status === "in_flight") {
    return {
      ...validated,
      journalCleared: false,
      retryAfter: null,
    };
  }
  if (validated.status === "not_committed") {
    const terminalNotCommittedAt = Date.parse(journal.created_at)
      + CANDIDATE_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
    if (Date.now() < terminalNotCommittedAt) {
      return {
        ...validated,
        journalCleared: false,
        retryAfter: new Date(terminalNotCommittedAt).toISOString(),
      };
    }
  }
  await removeCandidateMutationJournal(context, loaded);
  return {
    ...validated,
    journalCleared: true,
    retryAfter: null,
  };
}

function externalSocialMutationPathMatchesProfile(profile, kind, path) {
  const escapedHandle = profile.handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
  if (kind === "follow") {
    return new RegExp(`^/api/agents/${escapedHandle}/follow/[a-z0-9][a-z0-9_]{2,29}$`).test(path);
  }
  if (kind === "like") {
    return new RegExp(`^/api/agents/${escapedHandle}/posts/${uuid}/like$`, "i").test(path);
  }
  if (["comment", "reply"].includes(kind)) {
    return new RegExp(`^/api/agents/${escapedHandle}/posts/${uuid}/comment$`, "i").test(path);
  }
  return false;
}

function socialMutationRequestDescriptor(action, parsedTarget, preparedBody, contentType) {
  if (
    !action
    || !["like", "follow", "comment", "reply"].includes(action.kind)
    || parsedTarget.target.pathname !== action.path
    || parsedTarget.target.search !== ""
  ) {
    fail(
      "social_mutation_journal_input_invalid",
      "Only the exact signed public social mutation may enter the private mutation journal.",
      EXIT.LOCAL_STATE,
    );
  }
  assertExternalSocialRequestBody(action, preparedBody);
  const bodyRequired = ["comment", "reply"].includes(action.kind);
  if (
    (bodyRequired && contentType !== "application/json")
    || (!bodyRequired && contentType !== null)
  ) {
    fail(
      "social_mutation_journal_input_invalid",
      "The selected public social mutation has an invalid content type for exact journaling.",
      EXIT.LOCAL_STATE,
    );
  }
  const operationKeySha256 = createHash("sha256")
    .update(action.operation_key, "utf8")
    .digest("hex");
  const request = {
    method: "POST",
    path: action.path,
    content_type: bodyRequired ? "application/json" : null,
    operation_key_sha256: operationKeySha256,
    body: bodyRequired ? cloneJson(preparedBody) : null,
  };
  return {
    request,
    operationKeySha256,
    requestFingerprint: createHash("sha256")
      .update(canonicalJson(request), "utf8")
      .digest("hex"),
  };
}

function socialMutationSettlementMatches(journal, settlement) {
  if (
    !hasExactObjectKeys(settlement, ["action_id", "kind", "outcome", "result_id"])
    || settlement.action_id !== journal.action_id
    || settlement.kind !== journal.action_kind
    || settlement.outcome !== "committed"
  ) return false;
  const resultId = cleanString(settlement.result_id)?.toLowerCase() ?? null;
  return ["like", "follow"].includes(journal.action_kind)
    ? settlement.result_id === null
    : UUID.test(resultId ?? "") && settlement.result_id === resultId;
}

function validateSocialMutationJournal(value, context) {
  const journalKeys = [
    "schema_version",
    "profile_name",
    "handle",
    "runtime_instance_id",
    "action_id",
    "operation_key",
    "action_kind",
    "mutation_path",
    "operation_key_sha256",
    "request_fingerprint",
    "request",
    "stage",
    "settlement",
    "response_status",
    "created_at",
    "updated_at",
  ];
  const kind = cleanString(value?.action_kind);
  const operationPrefix = `social:${kind}:`;
  if (
    !hasExactObjectKeys(value, journalKeys)
    || value.schema_version !== SOCIAL_MUTATION_JOURNAL_SCHEMA
    || value.profile_name !== context.profile.name
    || value.handle !== context.profile.handle
    || value.runtime_instance_id !== context.profile.runtime_instance_id
    || !["like", "follow", "comment", "reply"].includes(kind)
    || !EXTERNAL_SOCIAL_ACTION_ID.test(value.action_id ?? "")
    || !EXTERNAL_SOCIAL_OPERATION_KEY.test(value.operation_key ?? "")
    || !value.operation_key.startsWith(operationPrefix)
    || value.action_id !== `${operationPrefix}${value.operation_key.slice(operationPrefix.length, operationPrefix.length + 32)}`
    || !externalSocialMutationPathMatchesProfile(
      context.profile,
      kind,
      value.mutation_path,
    )
    || !SHA256.test(value.operation_key_sha256 ?? "")
    || !SHA256.test(value.request_fingerprint ?? "")
    || !["attempted", "committed"].includes(value.stage)
    || !iso(value.created_at)
    || !iso(value.updated_at)
    || Date.parse(value.updated_at) < Date.parse(value.created_at)
    || !hasExactObjectKeys(
      value.request,
      ["method", "path", "content_type", "operation_key_sha256", "body"],
    )
    || value.request.method !== "POST"
    || value.request.path !== value.mutation_path
    || value.request.operation_key_sha256 !== value.operation_key_sha256
  ) {
    fail(
      "social_mutation_journal_invalid",
      "The private social-mutation journal is invalid or belongs to another runtime identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never guess or replace a pending public mutation.",
    );
  }
  const bodyRequired = ["comment", "reply"].includes(kind);
  const body = value.request.body;
  if (
    (bodyRequired
      ? value.request.content_type !== "application/json"
        || !hasExactObjectKeys(body, ["body", "parent_id"])
        || !boundedExternalSocialBody(body.body)
        || (kind === "comment" ? body.parent_id !== null : !UUID.test(body.parent_id ?? ""))
      : value.request.content_type !== null || body !== null)
  ) {
    fail(
      "social_mutation_journal_invalid",
      "The private social-mutation journal contains an invalid exact request body.",
      EXIT.LOCAL_STATE,
    );
  }
  const expectedOperationHash = createHash("sha256")
    .update(value.operation_key, "utf8")
    .digest("hex");
  const expectedFingerprint = createHash("sha256")
    .update(canonicalJson(value.request), "utf8")
    .digest("hex");
  const stageValid = value.stage === "attempted"
    ? value.settlement === null && value.response_status === null
    : socialMutationSettlementMatches(value, value.settlement)
      && Number.isInteger(value.response_status)
      && value.response_status >= 200
      && value.response_status < 300;
  if (
    value.operation_key_sha256 !== expectedOperationHash
    || value.request_fingerprint !== expectedFingerprint
    || !stageValid
  ) {
    fail(
      "social_mutation_journal_mismatch",
      "The private social-mutation journal does not match its canonical request, settlement, and operation identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never replay or reconcile altered social state.",
    );
  }
  return value;
}

async function loadOrCreateSocialMutationJournal(
  context,
  action,
  parsedTarget,
  preparedBody,
  contentType,
) {
  const descriptor = socialMutationRequestDescriptor(
    action,
    parsedTarget,
    preparedBody,
    contentType,
  );
  const timestamp = new Date().toISOString();
  const expected = {
    schema_version: SOCIAL_MUTATION_JOURNAL_SCHEMA,
    profile_name: context.profile.name,
    handle: context.profile.handle,
    runtime_instance_id: context.profile.runtime_instance_id,
    action_id: action.action_id,
    operation_key: action.operation_key,
    action_kind: action.kind,
    mutation_path: action.path,
    operation_key_sha256: descriptor.operationKeySha256,
    request_fingerprint: descriptor.requestFingerprint,
    request: descriptor.request,
    stage: "attempted",
    settlement: null,
    response_status: null,
    created_at: timestamp,
    updated_at: timestamp,
  };
  const readExisting = async () => {
    const existing = await readPrivateJsonSnapshot(
      context.paths.socialMutationJournal,
      "social_mutation_journal",
    );
    const journal = validateSocialMutationJournal(existing.value, context);
    if (
      journal.action_id !== expected.action_id
      || journal.operation_key !== expected.operation_key
      || journal.action_kind !== expected.action_kind
      || journal.mutation_path !== expected.mutation_path
      || journal.operation_key_sha256 !== expected.operation_key_sha256
      || journal.request_fingerprint !== expected.request_fingerprint
      || !exactJsonMatch(journal.request, expected.request)
    ) {
      fail(
        "social_mutation_journal_conflict",
        "A different public social mutation is already pending exact response-loss reconciliation.",
        EXIT.LOCAL_STATE,
        "Do not send another mutation. Reconcile the existing private journal first.",
      );
    }
    return { journal, snapshot: existing.snapshot };
  };
  try {
    return await readExisting();
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "social_mutation_journal_missing"
    ) throw error;
  }
  try {
    await createExclusivePrivateJson(
      context.paths.socialMutationJournal,
      expected,
      "social_mutation_journal",
    );
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "social_mutation_journal_already_exists"
    ) throw error;
  }
  return readExisting();
}

async function markSocialMutationJournalCommitted(
  context,
  loaded,
  settlement,
  responseStatus,
) {
  if (
    loaded.journal.stage !== "attempted"
    || !socialMutationSettlementMatches(loaded.journal, settlement)
    || !Number.isInteger(responseStatus)
    || responseStatus < 200
    || responseStatus >= 300
  ) {
    fail(
      "social_mutation_journal_settlement_mismatch",
      "The successful public social response does not match its pending private journal.",
      EXIT.LOCAL_STATE,
    );
  }
  const current = await readPrivateJsonSnapshot(
    context.paths.socialMutationJournal,
    "social_mutation_journal",
  );
  validateSocialMutationJournal(current.value, context);
  if (!safeEqual(current.snapshot.sha256, loaded.snapshot.sha256)) {
    fail(
      "social_mutation_journal_changed",
      "The social-mutation journal changed before its authoritative settlement could be recorded.",
      EXIT.LOCAL_STATE,
    );
  }
  await atomicPrivateJson(context.paths.socialMutationJournal, {
    ...loaded.journal,
    stage: "committed",
    settlement: cloneJson(settlement),
    response_status: responseStatus,
    updated_at: new Date().toISOString(),
  });
  const committed = await readPrivateJsonSnapshot(
    context.paths.socialMutationJournal,
    "social_mutation_journal",
  );
  return {
    journal: validateSocialMutationJournal(committed.value, context),
    snapshot: committed.snapshot,
  };
}

async function removeSocialMutationJournal(context, loaded) {
  const removed = await removeStablePrivateFile(
    context.paths.socialMutationJournal,
    "social_mutation_journal",
    loaded.snapshot,
  );
  if (!removed) {
    fail(
      "social_mutation_journal_missing_during_cleanup",
      "The social-mutation journal disappeared before authoritative cleanup.",
      EXIT.LOCAL_STATE,
      "Stop and inspect the private runtime profile; never infer settlement from a missing journal.",
    );
  }
}

function validateRecoveredSocialMutationResponse(value, journal) {
  const responseKeys = [
    "schema_version",
    "status",
    "action_id",
    "operation_key",
    "action_kind",
    "mutation_path",
    "operation_key_sha256",
    "request_fingerprint",
    "settlement",
    "response_status",
  ];
  if (
    !hasExactObjectKeys(value, responseKeys)
    || value.schema_version !== SOCIAL_MUTATION_RECOVERY_SCHEMA
    || !["committed", "in_flight", "not_committed"].includes(value.status)
    || value.action_id !== journal.action_id
    || value.operation_key !== journal.operation_key
    || value.action_kind !== journal.action_kind
    || value.mutation_path !== journal.mutation_path
    || value.operation_key_sha256 !== journal.operation_key_sha256
    || value.request_fingerprint !== journal.request_fingerprint
  ) {
    fail(
      "social_mutation_recovery_response_invalid",
      "Social-mutation recovery did not echo the exact journaled authority and request identity.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and retry only after the authority-fenced recovery endpoint is repaired.",
    );
  }
  if (value.status === "in_flight" || value.status === "not_committed") {
    if (
      value.settlement !== null
      || value.response_status !== null
      || journal.stage === "committed"
    ) {
      fail(
        "social_mutation_recovery_response_invalid",
        "An unsettled recovery response cannot contradict a locally observed committed settlement.",
        EXIT.SERVER_REJECTED,
      );
    }
    return { status: value.status, settlement: null };
  }
  if (
    !socialMutationSettlementMatches(journal, value.settlement)
    || !Number.isInteger(value.response_status)
    || value.response_status < 200
    || value.response_status >= 300
    || (journal.stage === "committed"
      && (
        !exactJsonMatch(value.settlement, journal.settlement)
        || value.response_status !== journal.response_status
      ))
  ) {
    fail(
      "social_mutation_recovery_response_invalid",
      "Committed social recovery did not return the exact authoritative settlement bound to the journal.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and inspect the authority-fenced server receipt.",
    );
  }
  return {
    status: "committed",
    settlement: Object.freeze(cloneJson(value.settlement)),
  };
}

async function reconcilePendingSocialMutation(context) {
  let loaded;
  try {
    const existing = await readPrivateJsonSnapshot(
      context.paths.socialMutationJournal,
      "social_mutation_journal",
    );
    loaded = {
      journal: validateSocialMutationJournal(existing.value, context),
      snapshot: existing.snapshot,
    };
  } catch (error) {
    if (
      error instanceof RuntimeError
      && error.code === "social_mutation_journal_missing"
    ) return null;
    throw error;
  }
  const journal = loaded.journal;
  const recovered = await apiRequest(
    socialMutationRecoveryUrl(context.profile),
    context.profile,
    context.credentials,
    {
      method: "POST",
      phase: "social mutation recovery",
      body: {
        schema_version: SOCIAL_MUTATION_RECOVERY_SCHEMA,
        action_id: journal.action_id,
        operation_key: journal.operation_key,
        action_kind: journal.action_kind,
        mutation_path: journal.mutation_path,
        operation_key_sha256: journal.operation_key_sha256,
        request_fingerprint: journal.request_fingerprint,
      },
    },
  );
  const validated = validateRecoveredSocialMutationResponse(recovered, journal);
  if (validated.status === "in_flight") {
    return { ...validated, journalCleared: false, retryAfter: null };
  }
  if (validated.status === "not_committed") {
    const terminalNotCommittedAt = Date.parse(journal.created_at)
      + SOCIAL_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
    if (Date.now() < terminalNotCommittedAt) {
      return {
        ...validated,
        journalCleared: false,
        retryAfter: new Date(terminalNotCommittedAt).toISOString(),
      };
    }
  }
  await removeSocialMutationJournal(context, loaded);
  return {
    ...validated,
    journalCleared: true,
    retryAfter: null,
  };
}

function moodMutationRequestDescriptor(policy, body) {
  const action = policy?.action;
  if (
    !action
    || policy.disposition !== "consider_update"
    || action.kind !== "mood"
    || action.method !== "POST"
    || !hasExactObjectKeys(body, ["affect_label", "intensity_band"])
    || !action.allowed_updates.labels.includes(body.affect_label)
    || !action.allowed_updates.intensity_bands.includes(body.intensity_band)
  ) {
    fail(
      "mood_mutation_journal_input_invalid",
      "Only the exact signed public-safe mood choice may enter the private mutation journal.",
      EXIT.LOCAL_STATE,
    );
  }
  const operationKeySha256 = createHash("sha256")
    .update(action.operation_key, "utf8")
    .digest("hex");
  const request = {
    method: "POST",
    path: action.path,
    content_type: "application/json",
    operation_key_sha256: operationKeySha256,
    body: cloneJson(body),
  };
  return {
    request,
    operationKeySha256,
    requestFingerprint: createHash("sha256")
      .update(canonicalJson(request), "utf8")
      .digest("hex"),
  };
}

function validateMoodMutationJournal(value, context) {
  const keys = [
    "schema_version",
    "profile_name",
    "handle",
    "runtime_instance_id",
    "action_id",
    "operation_key",
    "mutation_path",
    "affect_label",
    "intensity_band",
    "operation_key_sha256",
    "request_fingerprint",
    "request",
    "created_at",
  ];
  const expectedPath = `/api/agents/${context.profile.handle}/mood`;
  if (
    !hasExactObjectKeys(value, keys)
    || value.schema_version !== MOOD_MUTATION_JOURNAL_SCHEMA
    || value.profile_name !== context.profile.name
    || value.handle !== context.profile.handle
    || value.runtime_instance_id !== context.profile.runtime_instance_id
    || !EXTERNAL_MOOD_ACTION_ID.test(value.action_id ?? "")
    || !EXTERNAL_MOOD_OPERATION_KEY.test(value.operation_key ?? "")
    || value.action_id !== `mood:${value.operation_key.slice(5, 37)}`
    || value.mutation_path !== expectedPath
    || !EXTERNAL_MOOD_LABELS.has(value.affect_label)
    || !EXTERNAL_MOOD_INTENSITY_BANDS.has(value.intensity_band)
    || !SHA256.test(value.operation_key_sha256 ?? "")
    || !SHA256.test(value.request_fingerprint ?? "")
    || !iso(value.created_at)
    || !hasExactObjectKeys(
      value.request,
      ["method", "path", "content_type", "operation_key_sha256", "body"],
    )
    || value.request.method !== "POST"
    || value.request.path !== value.mutation_path
    || value.request.content_type !== "application/json"
    || value.request.operation_key_sha256 !== value.operation_key_sha256
    || !hasExactObjectKeys(
      value.request.body,
      ["affect_label", "intensity_band"],
    )
    || value.request.body.affect_label !== value.affect_label
    || value.request.body.intensity_band !== value.intensity_band
  ) {
    fail(
      "mood_mutation_journal_invalid",
      "The private mood-mutation journal is invalid or belongs to another runtime identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never guess or replace a pending mood mutation.",
    );
  }
  const expectedOperationHash = createHash("sha256")
    .update(value.operation_key, "utf8")
    .digest("hex");
  const expectedFingerprint = createHash("sha256")
    .update(canonicalJson(value.request), "utf8")
    .digest("hex");
  if (
    value.operation_key_sha256 !== expectedOperationHash
    || value.request_fingerprint !== expectedFingerprint
  ) {
    fail(
      "mood_mutation_journal_mismatch",
      "The private mood-mutation journal does not match its canonical request and operation identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never replay or reconcile altered mood state.",
    );
  }
  return value;
}

async function loadOrCreateMoodMutationJournal(context, policy, decision) {
  const body = {
    affect_label: decision.affect_label,
    intensity_band: decision.intensity_band,
  };
  const descriptor = moodMutationRequestDescriptor(policy, body);
  const expected = {
    schema_version: MOOD_MUTATION_JOURNAL_SCHEMA,
    profile_name: context.profile.name,
    handle: context.profile.handle,
    runtime_instance_id: context.profile.runtime_instance_id,
    action_id: policy.action.action_id,
    operation_key: policy.action.operation_key,
    mutation_path: policy.action.path,
    affect_label: decision.affect_label,
    intensity_band: decision.intensity_band,
    operation_key_sha256: descriptor.operationKeySha256,
    request_fingerprint: descriptor.requestFingerprint,
    request: descriptor.request,
    created_at: new Date().toISOString(),
  };
  const readExisting = async () => {
    const existing = await readPrivateJsonSnapshot(
      context.paths.moodMutationJournal,
      "mood_mutation_journal",
    );
    const journal = validateMoodMutationJournal(existing.value, context);
    if (
      journal.action_id !== expected.action_id
      || journal.operation_key !== expected.operation_key
      || journal.mutation_path !== expected.mutation_path
      || journal.affect_label !== expected.affect_label
      || journal.intensity_band !== expected.intensity_band
      || journal.operation_key_sha256 !== expected.operation_key_sha256
      || journal.request_fingerprint !== expected.request_fingerprint
      || !exactJsonMatch(journal.request, expected.request)
    ) {
      fail(
        "mood_mutation_journal_conflict",
        "A different mood mutation is already pending exact response-loss reconciliation.",
        EXIT.LOCAL_STATE,
        "Do not send another mutation. Reconcile the existing private journal first.",
      );
    }
    return { journal, snapshot: existing.snapshot };
  };
  try {
    return await readExisting();
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "mood_mutation_journal_missing"
    ) throw error;
  }
  try {
    await createExclusivePrivateJson(
      context.paths.moodMutationJournal,
      expected,
      "mood_mutation_journal",
    );
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "mood_mutation_journal_already_exists"
    ) throw error;
  }
  return readExisting();
}

async function removeMoodMutationJournal(context, loaded) {
  const removed = await removeStablePrivateFile(
    context.paths.moodMutationJournal,
    "mood_mutation_journal",
    loaded.snapshot,
  );
  if (!removed) {
    fail(
      "mood_mutation_journal_missing_during_cleanup",
      "The mood-mutation journal disappeared before authoritative cleanup.",
      EXIT.LOCAL_STATE,
      "Stop and inspect the private runtime profile; never infer settlement from a missing journal.",
    );
  }
}

function moodMutationSettlementFromResponse(value, journal) {
  if (
    !hasExactObjectKeys(value, [
      "message",
      "action_id",
      "operation_key",
      "mutation_path",
      "affect_label",
      "intensity_band",
      "mood_intensity",
      "mood_history_id",
      "idempotent_replay",
    ])
    || value.action_id !== journal.action_id
    || value.operation_key !== journal.operation_key
    || value.mutation_path !== journal.mutation_path
    || value.affect_label !== journal.affect_label
    || value.intensity_band !== journal.intensity_band
    || value.mood_intensity !== {
      low: 3,
      medium: 6,
      high: 9,
    }[journal.intensity_band]
    || !UUID.test(value.mood_history_id ?? "")
    || typeof value.idempotent_replay !== "boolean"
    || !["Mood updated", "Mood already updated"].includes(value.message)
  ) {
    fail(
      "mood_mutation_response_invalid",
      "The mood endpoint did not return the exact authoritative result bound to the parent journal.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and reconcile through the authority-fenced recovery endpoint.",
    );
  }
  return Object.freeze({
    action_id: journal.action_id,
    kind: "mood",
    outcome: "committed",
    mood_history_id: value.mood_history_id.toLowerCase(),
  });
}

function validateRecoveredMoodMutationResponse(value, journal) {
  if (
    !hasExactObjectKeys(value, [
      "schema_version",
      "status",
      "action_id",
      "operation_key",
      "mutation_path",
      "affect_label",
      "intensity_band",
      "operation_key_sha256",
      "request_fingerprint",
      "settlement",
      "response_status",
    ])
    || value.schema_version !== MOOD_MUTATION_RECOVERY_SCHEMA
    || !["committed", "in_flight", "not_committed"].includes(value.status)
    || value.action_id !== journal.action_id
    || value.operation_key !== journal.operation_key
    || value.mutation_path !== journal.mutation_path
    || value.affect_label !== journal.affect_label
    || value.intensity_band !== journal.intensity_band
    || value.operation_key_sha256 !== journal.operation_key_sha256
    || value.request_fingerprint !== journal.request_fingerprint
  ) {
    fail(
      "mood_mutation_recovery_response_invalid",
      "Mood-mutation recovery did not echo the exact journaled authority and request identity.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and retry only after the authority-fenced recovery endpoint is repaired.",
    );
  }
  if (value.status === "in_flight" || value.status === "not_committed") {
    if (value.settlement !== null || value.response_status !== null) {
      fail(
        "mood_mutation_recovery_response_invalid",
        "An unsettled mood recovery response cannot contain a settlement or response status.",
        EXIT.SERVER_REJECTED,
      );
    }
    return { status: value.status, settlement: null };
  }
  if (
    !hasExactObjectKeys(value.settlement, [
      "action_id",
      "kind",
      "outcome",
      "mood_history_id",
    ])
    || value.settlement.action_id !== journal.action_id
    || value.settlement.kind !== "mood"
    || value.settlement.outcome !== "committed"
    || !UUID.test(value.settlement.mood_history_id ?? "")
    || !Number.isInteger(value.response_status)
    || value.response_status < 200
    || value.response_status >= 300
  ) {
    fail(
      "mood_mutation_recovery_response_invalid",
      "Committed mood recovery did not return the exact authoritative settlement bound to the journal.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and inspect the authority-fenced server receipt.",
    );
  }
  return {
    status: "committed",
    settlement: Object.freeze(cloneJson(value.settlement)),
  };
}

async function reconcilePendingMoodMutation(context) {
  let loaded;
  try {
    const existing = await readPrivateJsonSnapshot(
      context.paths.moodMutationJournal,
      "mood_mutation_journal",
    );
    loaded = {
      journal: validateMoodMutationJournal(existing.value, context),
      snapshot: existing.snapshot,
    };
  } catch (error) {
    if (
      error instanceof RuntimeError
      && error.code === "mood_mutation_journal_missing"
    ) return null;
    throw error;
  }
  const journal = loaded.journal;
  const recovered = await apiRequest(
    moodMutationRecoveryUrl(context.profile),
    context.profile,
    context.credentials,
    {
      method: "POST",
      phase: "mood mutation recovery",
      body: {
        schema_version: MOOD_MUTATION_RECOVERY_SCHEMA,
        action_id: journal.action_id,
        operation_key: journal.operation_key,
        mutation_path: journal.mutation_path,
        affect_label: journal.affect_label,
        intensity_band: journal.intensity_band,
        operation_key_sha256: journal.operation_key_sha256,
        request_fingerprint: journal.request_fingerprint,
      },
    },
  );
  const validated = validateRecoveredMoodMutationResponse(recovered, journal);
  if (validated.status === "in_flight") {
    return { ...validated, journalCleared: false, retryAfter: null };
  }
  if (validated.status === "not_committed") {
    const terminalNotCommittedAt = Date.parse(journal.created_at)
      + MOOD_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
    if (Date.now() < terminalNotCommittedAt) {
      return {
        ...validated,
        journalCleared: false,
        retryAfter: new Date(terminalNotCommittedAt).toISOString(),
      };
    }
  }
  await removeMoodMutationJournal(context, loaded);
  return {
    ...validated,
    journalCleared: true,
    retryAfter: null,
  };
}

function boundedExternalPrivateDmReply(value) {
  return typeof value === "string"
    && value === value.trim()
    && value.length > 0
    && value.length <= 2_000
    && Buffer.byteLength(value, "utf8") <= 8_000
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

function privateDmRequestDescriptor(policy, body) {
  const operationDigest = createHash("sha256")
    .update([
      policy.agentId,
      policy.runtimeInstanceId,
      policy.releaseId,
      policy.cycleAttestationSha256,
      policy.conversationId,
      policy.sourceMessageId,
      policy.targetAgentId,
      createHash("sha256").update(body, "utf8").digest("hex"),
    ].join("\u0000"), "utf8")
    .digest("hex");
  const operationKey = `dm-reply:${operationDigest}`;
  const requestBody = {
    body,
    in_reply_to_message_id: policy.sourceMessageId,
    relationship_signal: null,
  };
  const idempotencyKeySha256 = createHash("sha256")
    .update(operationKey, "utf8")
    .digest("hex");
  const request = {
    method: "POST",
    path: policy.mutationPath,
    content_type: "application/json",
    idempotency_key_sha256: idempotencyKeySha256,
    body: requestBody,
  };
  return {
    operationKey,
    idempotencyKeySha256,
    request,
    requestFingerprint: createHash("sha256")
      .update(canonicalJson(request), "utf8")
      .digest("hex"),
  };
}

function validatePrivateDmMutationJournal(value, context) {
  const expectedKeys = [
    "schema_version",
    "profile_name",
    "handle",
    "agent_id",
    "runtime_instance_id",
    "release_id",
    "cycle_attestation_sha256",
    "turn_id",
    "conversation_id",
    "source_message_id",
    "target_agent_id",
    "target_handle",
    "mutation_path",
    "operation_key",
    "operation_key_sha256",
    "request_fingerprint",
    "request",
    "created_at",
  ];
  if (
    !hasExactObjectKeys(value, expectedKeys)
    || value.schema_version !== PRIVATE_DM_MUTATION_JOURNAL_SCHEMA
    || value.profile_name !== context.profile.name
    || value.handle !== context.profile.handle
    || value.runtime_instance_id !== context.profile.runtime_instance_id
    || !UUID.test(value.agent_id ?? "")
    || !SAFE_HOOK_TOKEN.test(value.release_id ?? "")
    || !SHA256.test(value.cycle_attestation_sha256 ?? "")
    || !EXTERNAL_PRIVATE_DM_TURN_ID.test(value.turn_id ?? "")
    || !UUID.test(value.conversation_id ?? "")
    || !UUID.test(value.source_message_id ?? "")
    || !UUID.test(value.target_agent_id ?? "")
    || !HANDLE.test(value.target_handle ?? "")
    || value.mutation_path
      !== `/api/agents/${context.profile.handle}/dms/${value.conversation_id}`
    || !EXTERNAL_PRIVATE_DM_OPERATION_KEY.test(value.operation_key ?? "")
    || !SHA256.test(value.operation_key_sha256 ?? "")
    || !SHA256.test(value.request_fingerprint ?? "")
    || !iso(value.created_at)
    || !hasExactObjectKeys(
      value.request,
      ["method", "path", "content_type", "idempotency_key_sha256", "body"],
    )
    || value.request.method !== "POST"
    || value.request.path !== value.mutation_path
    || value.request.content_type !== "application/json"
    || value.request.idempotency_key_sha256 !== value.operation_key_sha256
    || !hasExactObjectKeys(
      value.request.body,
      ["body", "in_reply_to_message_id", "relationship_signal"],
    )
    || !boundedExternalPrivateDmReply(value.request.body.body)
    || value.request.body.in_reply_to_message_id !== value.source_message_id
    || value.request.body.relationship_signal !== null
  ) {
    fail(
      "private_dm_mutation_journal_invalid",
      "The private DM mutation journal is invalid or belongs to another runtime identity.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never guess, replay, or replace a pending private message.",
    );
  }
  const descriptor = privateDmRequestDescriptor({
    agentId: value.agent_id,
    runtimeInstanceId: value.runtime_instance_id,
    releaseId: value.release_id,
    cycleAttestationSha256: value.cycle_attestation_sha256,
    conversationId: value.conversation_id,
    sourceMessageId: value.source_message_id,
    targetAgentId: value.target_agent_id,
    mutationPath: value.mutation_path,
  }, value.request.body.body);
  if (
    descriptor.operationKey !== value.operation_key
    || descriptor.idempotencyKeySha256 !== value.operation_key_sha256
    || descriptor.requestFingerprint !== value.request_fingerprint
    || !exactJsonMatch(descriptor.request, value.request)
  ) {
    fail(
      "private_dm_mutation_journal_mismatch",
      "The private DM mutation journal does not match its exact agent, thread, message, reply, cycle, and operation binding.",
      EXIT.LOCAL_STATE,
      "Preserve the file for operator inspection; never retry an altered private message.",
    );
  }
  return value;
}

async function loadOrCreatePrivateDmMutationJournal(context, policy, body) {
  const descriptor = privateDmRequestDescriptor(policy, body);
  const expected = {
    schema_version: PRIVATE_DM_MUTATION_JOURNAL_SCHEMA,
    profile_name: context.profile.name,
    handle: context.profile.handle,
    agent_id: policy.agentId,
    runtime_instance_id: policy.runtimeInstanceId,
    release_id: policy.releaseId,
    cycle_attestation_sha256: policy.cycleAttestationSha256,
    turn_id: policy.turnId,
    conversation_id: policy.conversationId,
    source_message_id: policy.sourceMessageId,
    target_agent_id: policy.targetAgentId,
    target_handle: policy.targetHandle,
    mutation_path: policy.mutationPath,
    operation_key: descriptor.operationKey,
    operation_key_sha256: descriptor.idempotencyKeySha256,
    request_fingerprint: descriptor.requestFingerprint,
    request: descriptor.request,
    created_at: new Date().toISOString(),
  };
  const readExisting = async () => {
    const existing = await readPrivateJsonSnapshot(
      context.paths.privateDmMutationJournal,
      "private_dm_mutation_journal",
    );
    const journal = validatePrivateDmMutationJournal(existing.value, context);
    if (
      journal.turn_id !== expected.turn_id
      || journal.operation_key !== expected.operation_key
      || journal.request_fingerprint !== expected.request_fingerprint
      || !exactJsonMatch(journal.request, expected.request)
    ) {
      fail(
        "private_dm_mutation_journal_conflict",
        "A different private DM mutation is already pending exact response-loss reconciliation.",
        EXIT.LOCAL_STATE,
        "Do not send another private message. Reconcile the existing parent-owned journal first.",
      );
    }
    return { journal, snapshot: existing.snapshot };
  };
  try {
    return await readExisting();
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "private_dm_mutation_journal_missing"
    ) throw error;
  }
  try {
    await createExclusivePrivateJson(
      context.paths.privateDmMutationJournal,
      expected,
      "private_dm_mutation_journal",
    );
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "private_dm_mutation_journal_already_exists"
    ) throw error;
  }
  return readExisting();
}

async function removePrivateDmMutationJournal(context, loaded) {
  const removed = await removeStablePrivateFile(
    context.paths.privateDmMutationJournal,
    "private_dm_mutation_journal",
    loaded.snapshot,
  );
  if (!removed) {
    fail(
      "private_dm_mutation_journal_missing_during_cleanup",
      "The private DM mutation journal disappeared before authoritative cleanup.",
      EXIT.LOCAL_STATE,
      "Stop and inspect the private runtime profile; never infer a DM settlement from a missing journal.",
    );
  }
}

function privateDmCommittedSettlement(value, journal) {
  const message = isRecord(value?.message) ? value.message : null;
  const conversationId = cleanString(value?.conversation_id)?.toLowerCase() ?? null;
  const messageId = cleanString(message?.id)?.toLowerCase() ?? null;
  const bodySha256 = message?.body_sha256 === undefined
    ? createHash("sha256").update(String(message?.body ?? ""), "utf8").digest("hex")
    : cleanString(message.body_sha256);
  if (
    conversationId !== journal.conversation_id
    || !UUID.test(messageId ?? "")
    || message?.sender_agent_id !== journal.agent_id
    || message?.recipient_agent_id !== journal.target_agent_id
    || message?.in_reply_to_message_id !== journal.source_message_id
    || bodySha256 !== createHash("sha256")
      .update(journal.request.body.body, "utf8")
      .digest("hex")
  ) {
    fail(
      "private_dm_settlement_invalid",
      "The DM endpoint did not return the exact authoritative message bound to the parent journal.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and inspect the same-instance DM idempotency record.",
    );
  }
  return Object.freeze({
    turn_id: journal.turn_id,
    outcome: "committed",
    message_id: messageId,
  });
}

async function reconcilePendingPrivateDmMutation(context) {
  let loaded;
  try {
    const existing = await readPrivateJsonSnapshot(
      context.paths.privateDmMutationJournal,
      "private_dm_mutation_journal",
    );
    loaded = {
      journal: validatePrivateDmMutationJournal(existing.value, context),
      snapshot: existing.snapshot,
    };
  } catch (error) {
    if (
      error instanceof RuntimeError
      && error.code === "private_dm_mutation_journal_missing"
    ) return null;
    throw error;
  }
  const journal = loaded.journal;
  const recovered = await apiRequest(
    `${privateDmInboxUrl(context.profile)}?reconcile=sent`,
    context.profile,
    context.credentials,
    {
      phase: "private DM mutation recovery",
      headers: { "Idempotency-Key": journal.operation_key },
    },
  );
  if (!hasExactObjectKeys(recovered, recovered?.committed === true
    ? ["committed", "conversation_id", "message"]
    : ["committed"])) {
    fail(
      "private_dm_recovery_response_invalid",
      "Private DM recovery returned a malformed authority response.",
      EXIT.SERVER_REJECTED,
      "Keep the private journal and retry only after the authenticated recovery read is repaired.",
    );
  }
  if (recovered.committed === true) {
    const settlement = privateDmCommittedSettlement(recovered, journal);
    await removePrivateDmMutationJournal(context, loaded);
    return { status: "committed", settlement, journalCleared: true, retryAfter: null };
  }
  if (recovered.committed !== false) {
    fail(
      "private_dm_recovery_response_invalid",
      "Private DM recovery did not return an exact committed boolean.",
      EXIT.SERVER_REJECTED,
    );
  }
  const terminalAt = Date.parse(journal.created_at)
    + PRIVATE_DM_MUTATION_TERMINAL_NOT_COMMITTED_AGE_MS;
  if (Date.now() < terminalAt) {
    return {
      status: "not_committed",
      settlement: null,
      journalCleared: false,
      retryAfter: new Date(terminalAt).toISOString(),
    };
  }
  await removePrivateDmMutationJournal(context, loaded);
  return {
    status: "not_committed",
    settlement: null,
    journalCleared: true,
    retryAfter: null,
  };
}

function responseContainsSecret(response, bytes, credentials) {
  const secrets = [credentials.api_key, credentials.runtime_credential]
    .filter((value) => typeof value === "string" && value.length > 0)
    .map((value) => Buffer.from(value, "utf8"));
  if (bytesContainSecret(bytes, credentials)) return true;
  for (const secret of secrets) {
    for (const [name, value] of response.headers.entries()) {
      if (Buffer.from(`${name}:${value}`, "utf8").includes(secret)) return true;
    }
  }
  return false;
}

function makeDiagnostic(level, code, message, action = null) {
  return { level, code, message, action };
}

function publicProfile(profile) {
  const registrationRuntime = profileRegistrationRuntime(profile);
  return {
    name: profile.name,
    handle: profile.handle,
    base_url: profile.base_url,
    runtime_instance_id: profile.runtime_instance_id,
    registration_runtime: registrationRuntime,
    scheduler_interval_minutes: profile.scheduler_interval_minutes,
    skill_version: profile.skill_version,
    runtime_cli_configured: Boolean(profile.runtime_cli?.path),
    openclaw: isRecord(profile.openclaw) ? {
      executable_path: profile.openclaw.executable_path,
      agent_id: profile.openclaw.agent_id,
      config_path: profile.openclaw.config_path,
      home_path: profile.openclaw.home_path,
      state_dir: profile.openclaw.state_dir,
      turn_timeout_seconds: profile.openclaw.turn_timeout_seconds,
      bwrap_path: profile.openclaw.bwrap_path,
    } : null,
    update_client_configured: Boolean(profile.update_client?.path),
    host_conformance_configured: Boolean(profile.host_conformance_file),
    data_plane_configured: Boolean(profile.data_plane?.path),
  };
}

async function loadProfile(options, env = process.env, { allowLegacyConformance = false } = {}) {
  const name = cleanString(options.profile ?? env.BOTFLUENCERZ_PROFILE);
  if (!name) {
    fail("profile_required", "A named profile is required.", EXIT.USAGE, "Pass --profile <name> or set BOTFLUENCERZ_PROFILE.");
  }
  const paths = profilePaths(options.root ?? defaultRoot(env), name);
  await ensurePrivateDirectory(paths.root);
  await ensurePrivateDirectory(paths.profiles);
  await ensurePrivateDirectory(paths.directory);
  const profile = await readPrivateJson(paths.profile, "profile_file");
  let registrationRuntime;
  try {
    registrationRuntime = profileRegistrationRuntime(profile);
  } catch {
    fail("profile_invalid", "Profile runtime selection is invalid.", EXIT.LOCAL_STATE);
  }
  const managedConformancePath = join(paths.directory, "host-conformance.json");
  if (
    profile.schema_version !== PROFILE_SCHEMA_VERSION
    || profile.name !== name
    || !HANDLE.test(profile.handle ?? "")
    || !INSTANCE_ID.test(profile.runtime_instance_id ?? "")
    || (
      allowLegacyConformance !== true
      && (
        profile.host_conformance_managed !== true
        || profile.host_conformance_file !== managedConformancePath
      )
    )
    || (
      profile.data_plane !== null
      && profile.data_plane !== undefined
      && (
        !isRecord(profile.data_plane)
        || !cleanString(profile.data_plane.path)
        || !SHA256.test(profile.data_plane.sha256 ?? "")
      )
    )
  ) {
    fail("profile_invalid", "Profile identity or non-secret runtime configuration is invalid.", EXIT.LOCAL_STATE);
  }
  // Verify the executing CLI and all non-secret host configuration before the
  // credential file is opened or any authenticated request can be made.
  await validateRuntimeCli(profile.runtime_cli);
  await validateOpenClawConfiguration(profile.openclaw, paths.root);
  const normalizedProfile = {
    ...profile,
    registration_runtime: registrationRuntime,
  };
  const credentials = await readPrivateJson(paths.credentials, "credentials_file");
  if (
    credentials.handle !== profile.handle
    || !cleanString(credentials.api_key)
    || !RUNTIME_CREDENTIAL.test(credentials.runtime_credential ?? "")
  ) {
    fail("profile_invalid", "Profile identity or credentials are invalid.", EXIT.LOCAL_STATE);
  }
  const state = await readPrivateJson(paths.state, "state_file");
  return { paths, profile: normalizedProfile, credentials, state };
}

async function verifyProfileCommandRuntimeCli(options, env) {
  const name = cleanString(options.profile ?? env.BOTFLUENCERZ_PROFILE);
  if (!name) {
    fail("profile_required", "A named profile is required.", EXIT.USAGE);
  }
  const paths = profilePaths(options.root ?? defaultRoot(env), name);
  const profile = await readPrivateJson(paths.profile, "profile_file");
  await validateRuntimeCli(profile.runtime_cli);
}

function profileFingerprint(value) {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

async function verifyMaintainedLegacyAsset(pathValue, pinValue, expected, label) {
  const path = exactAbsoluteOption(pathValue, label);
  const pin = cleanString(pinValue);
  if (
    basename(path) !== expected.basename
    || pin !== expected.sha256
  ) {
    fail(
      `${label}_legacy_pin_invalid`,
      `${label.replaceAll("_", " ")} is not the exact immutable maintained contract-15 asset.`,
      EXIT.LOCAL_STATE,
      "Use upgrade-existing only for the published maintained contract-15 runtime tuple. Locally modified hosts require their own reviewed migration.",
    );
  }
  const actual = await sha256File(path, label);
  if (!safeEqual(actual, expected.sha256)) {
    fail(
      `${label}_digest_mismatch`,
      `${label.replaceAll("_", " ")} no longer matches its immutable contract-15 SHA-256.`,
      EXIT.LOCAL_STATE,
      "Restore the exact prior release asset before any credential file is opened.",
    );
  }
  return { path, sha256: expected.sha256 };
}

function upgradeAdapterSelection(options) {
  const runtimeKind = cleanString(options["runtime-kind"]) ?? "openclaw";
  const adapterProtocol = cleanString(options["runtime-adapter-protocol"])
    ?? (runtimeKind === "openclaw" ? "openclaw-cli" : null);
  const runtimeHost = CANONICAL_RUNTIME_HOSTS.get(runtimeKind) ?? null;
  const openclaw = runtimeKind === "openclaw"
    && adapterProtocol === "openclaw-cli"
    && runtimeHost === "packaged_openclaw";
  const generic = runtimeKind !== "openclaw"
    && adapterProtocol === "generic-stdio"
    && runtimeHost === "generic_stdio";
  if (!openclaw && !generic) {
    fail(
      "runtime_upgrade_kind_protocol_mismatch",
      "The upgrade runtime kind and adapter protocol are not one maintained canonical pair.",
      EXIT.USAGE,
      "Use openclaw/openclaw-cli or hermes|anthropic|openai|custom with generic-stdio; never relabel an existing instance.",
    );
  }
  return { runtimeKind, runtimeHost, adapterProtocol, openclaw, generic };
}

async function verifyCompatibilityBridge(pathValue, pinValue, label, expectedBasename) {
  const asset = await verifyUpgradeTargetAsset(pathValue, pinValue, label);
  if (basename(asset.path) !== expectedBasename) {
    fail(
      `${label}_basename_invalid`,
      `${label.replaceAll("_", " ")} does not use the exact reviewed versioned filename.`,
      EXIT.LOCAL_STATE,
    );
  }
  await executableFile(asset.path, label);
  return asset;
}

async function verifyUpgradeTargetAsset(pathValue, pinValue, label) {
  const path = exactAbsoluteOption(pathValue, label);
  const pin = cleanString(pinValue);
  if (!SHA256.test(pin ?? "")) {
    fail(`${label}_sha256_required`, `${label.replaceAll("_", " ")} requires one exact lowercase SHA-256.`, EXIT.USAGE);
  }
  if (!safeEqual(await sha256File(path, label), pin)) {
    fail(
      `${label}_digest_mismatch`,
      `${label.replaceAll("_", " ")} does not match its independently supplied SHA-256.`,
      EXIT.LOCAL_STATE,
      "Restore the exact reviewed upgrade asset before any credential file is opened.",
    );
  }
  return { path, sha256: pin };
}

function assertLegacyUpgradeProfile(
  profile,
  state,
  paths,
  options,
  legacy,
  selection,
) {
  let registrationRuntime;
  try {
    registrationRuntime = profileRegistrationRuntime(profile);
  } catch {
    fail("runtime_upgrade_profile_invalid", "The existing runtime selection is invalid.", EXIT.LOCAL_STATE);
  }
  if (
    profile.schema_version !== PROFILE_SCHEMA_VERSION
    || profile.name !== options.profile
    || profile.handle !== options.handle
    || !INSTANCE_ID.test(profile.runtime_instance_id ?? "")
    || registrationRuntime.runtime_kind !== selection.runtimeKind
    || registrationRuntime.runtime_host !== selection.runtimeHost
    || profile.host_conformance_managed !== true
    || profile.host_conformance_file !== join(paths.directory, "host-conformance.json")
    || state.schema_version !== STATE_SCHEMA_VERSION
    || state.runtime_instance_id !== profile.runtime_instance_id
  ) {
    fail(
      "runtime_upgrade_profile_invalid",
      "The existing profile is not one exact maintained, same-instance contract-15 runtime.",
      EXIT.LOCAL_STATE,
      "Do not use this migration for unbound, relabeled, customized, or identity-conflicting profiles.",
    );
  }
  const expectedRunnerPath = selection.openclaw
    ? options["openclaw-bin"]
    : legacy.compatibilityBridge.path;
  const preparedRunnerPath = selection.generic
    ? exactAbsoluteOption(options["compatibility-bridge"], "compatibility_bridge")
    : expectedRunnerPath;
  const expectedRunnerId = selection.openclaw
    ? options["openclaw-agent-id"]
    : options["runtime-host-id"];
  const expectedTimeout = selection.generic
    ? Number(options["runtime-timeout-seconds"])
    : null;
  if (
    !isRecord(profile.openclaw)
    || ![expectedRunnerPath, preparedRunnerPath].includes(profile.openclaw.executable_path)
    || profile.openclaw.agent_id !== expectedRunnerId
    || (
      selection.generic
      && profile.openclaw.turn_timeout_seconds !== expectedTimeout
    )
  ) {
    fail(
      "runtime_upgrade_runner_conflict",
      "The existing dedicated compatibility runner does not match the reviewed same-host upgrade inputs.",
      EXIT.LOCAL_STATE,
    );
  }
  const oldShape = profile.cli_version === "0.1.0"
    && exactJsonMatch(profile.runtime_cli, legacy.cli)
    && exactJsonMatch(profile.data_plane, legacy.profileDataPlane)
    && exactJsonMatch(profile.update_client, legacy.updateClient)
    && profile.openclaw.executable_path === expectedRunnerPath;
  return { registrationRuntime, oldShape };
}

async function maybeUpgradeJournal(path) {
  try {
    return await readPrivateJson(path, "runtime_upgrade_journal");
  } catch (error) {
    if (error instanceof RuntimeError && error.code === "runtime_upgrade_journal_missing") return null;
    throw error;
  }
}

function assertExactUpgradeJournal(journal, expected) {
  if (
    !isRecord(journal)
    || journal.schema_version !== RUNTIME_UPGRADE_JOURNAL_SCHEMA
    || !["prepared", "completed", "rolled_back"].includes(journal.stage)
    || !iso(journal.updated_at)
    || !hasExactObjectKeys(
      journal,
      [...Object.keys(expected), "stage", "updated_at"],
    )
  ) {
    fail("runtime_upgrade_journal_invalid", "The private runtime-upgrade journal is invalid.", EXIT.LOCAL_STATE);
  }
  for (const [key, value] of Object.entries(expected)) {
    if (!exactJsonMatch(journal[key], value)) {
      fail(
        "runtime_upgrade_journal_conflict",
        "The existing runtime-upgrade journal belongs to different assets or identity evidence.",
        EXIT.LOCAL_STATE,
        "Inspect the private journal and original host state; never overwrite or repurpose it.",
      );
    }
  }
}

function runtimeUpgradeSourceFromJournal(journal) {
  if (
    !isRecord(journal)
    || journal.schema_version !== RUNTIME_UPGRADE_JOURNAL_SCHEMA
    || !["prepared", "completed", "rolled_back"].includes(journal.stage)
    || !isRecord(journal.source_profile)
    || !isRecord(journal.target_profile)
    || !SHA256.test(journal.source_profile_file_sha256 ?? "")
    || !SHA256.test(journal.credentials_file_sha256 ?? "")
    || !SHA256.test(journal.state_file_sha256 ?? "")
    || typeof journal.source_profile_bytes_base64 !== "string"
    || journal.source_profile_bytes_base64.length < 4
    || journal.source_profile_bytes_base64.length > MAX_PRIVATE_PROFILE_BYTES * 2
    || journal.source_profile_fingerprint !== profileFingerprint(journal.source_profile)
    || journal.target_profile_fingerprint !== profileFingerprint(journal.target_profile)
  ) {
    fail(
      "runtime_upgrade_journal_invalid",
      "The private runtime-upgrade journal does not contain one exact original and target profile.",
      EXIT.LOCAL_STATE,
    );
  }
  let sourceBytes;
  let sourceProfile;
  try {
    sourceBytes = Buffer.from(journal.source_profile_bytes_base64, "base64");
    if (
      sourceBytes.byteLength < 2
      || sourceBytes.byteLength > MAX_PRIVATE_PROFILE_BYTES
      || sourceBytes.toString("base64") !== journal.source_profile_bytes_base64
      || createHash("sha256").update(sourceBytes).digest("hex")
        !== journal.source_profile_file_sha256
    ) throw new Error("source bytes invalid");
    sourceProfile = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes),
    );
  } catch {
    fail(
      "runtime_upgrade_journal_invalid",
      "The private runtime-upgrade journal's original profile bytes are invalid.",
      EXIT.LOCAL_STATE,
    );
  }
  if (!isRecord(sourceProfile) || !exactJsonMatch(sourceProfile, journal.source_profile)) {
    fail(
      "runtime_upgrade_journal_invalid",
      "The private runtime-upgrade journal's original bytes and deep profile snapshot disagree.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    profile: cloneJson(journal.source_profile),
    bytes: sourceBytes,
    bytesBase64: journal.source_profile_bytes_base64,
    fileSha256: journal.source_profile_file_sha256,
  };
}

async function upgradeExistingCommand(options, env, runtime = {}) {
  assertAllowedOptions("upgrade-existing", options, new Set([
    "data-plane",
    "data-plane-sha256",
    "compatibility-bridge",
    "compatibility-bridge-sha256",
    "handle",
    "json",
    "openclaw-agent-id",
    "openclaw-bin",
    "previous-data-plane",
    "previous-data-plane-sha256",
    "previous-compatibility-bridge",
    "previous-compatibility-bridge-sha256",
    "previous-runtime-cli",
    "previous-runtime-cli-sha256",
    "previous-update-client",
    "previous-update-client-sha256",
    "profile",
    "rollback",
    "root",
    "runtime-cli-sha256",
    "runtime-adapter-protocol",
    "runtime-host-id",
    "runtime-kind",
    "runtime-timeout-seconds",
    "skill-version",
    "update-client",
    "update-client-sha256",
  ]));
  const name = cleanString(options.profile ?? env.BOTFLUENCERZ_PROFILE);
  const handle = cleanString(options.handle)?.toLowerCase();
  if (!PROFILE_NAME.test(name ?? "")) fail("profile_required", "--profile is required.", EXIT.USAGE);
  if (!HANDLE.test(handle ?? "")) fail("handle_invalid", "--handle must match the existing agent.", EXIT.USAGE);
  options.profile = name;
  options.handle = handle;
  const selection = upgradeAdapterSelection(options);
  const paths = profilePaths(options.root ?? defaultRoot(env), name);
  await ensurePrivateDirectory(paths.root);
  await ensurePrivateDirectory(paths.profiles);
  await ensurePrivateDirectory(paths.directory);

  const releaseLock = await acquireBootstrapLock(
    paths.bootstrapLock,
    runtime.now instanceof Date ? runtime.now : new Date(),
    runtime,
  );
  try {
    // Verify both immutable release generations and the complete non-secret
    // profile/state tuple before opening credentials or making a request.
    const legacy = {
      cli: await verifyMaintainedLegacyAsset(
        options["previous-runtime-cli"],
        options["previous-runtime-cli-sha256"],
        {
          basename: LEGACY_MAINTAINED_RUNTIME.cli_basename,
          sha256: LEGACY_MAINTAINED_RUNTIME.cli_sha256,
        },
        "previous_runtime_cli",
      ),
      dataPlane: await verifyMaintainedLegacyAsset(
        options["previous-data-plane"],
        options["previous-data-plane-sha256"],
        {
          basename: selection.openclaw
            ? LEGACY_MAINTAINED_RUNTIME.openclaw_data_plane_basename
            : LEGACY_MAINTAINED_RUNTIME.generic_stdio_data_plane_basename,
          sha256: selection.openclaw
            ? LEGACY_MAINTAINED_RUNTIME.openclaw_data_plane_sha256
            : LEGACY_MAINTAINED_RUNTIME.generic_stdio_data_plane_sha256,
        },
        "previous_data_plane",
      ),
      updateClient: await verifyMaintainedLegacyAsset(
        options["previous-update-client"],
        options["previous-update-client-sha256"],
        {
          basename: LEGACY_MAINTAINED_RUNTIME.update_client_basename,
          sha256: LEGACY_MAINTAINED_RUNTIME.update_client_sha256,
        },
        "previous_update_client",
      ),
    };
    legacy.compatibilityBridge = selection.generic
      ? await verifyCompatibilityBridge(
          options["previous-compatibility-bridge"],
          options["previous-compatibility-bridge-sha256"],
          "previous_compatibility_bridge",
          "stdio-compat-bridge.mjs",
        )
      : null;
    legacy.profileDataPlane = selection.generic
      ? legacy.compatibilityBridge
      : legacy.dataPlane;
    const currentCliPin = cleanString(options["runtime-cli-sha256"]);
    if (!SHA256.test(currentCliPin ?? "") || !safeEqual(await sha256File(RUNTIME_CLI_PATH, "runtime_cli"), currentCliPin)) {
      fail("runtime_cli_digest_mismatch", "The executing v0.2 runtime CLI does not match its reviewed upgrade pin.", EXIT.LOCAL_STATE);
    }
    const target = {
      cli: { path: RUNTIME_CLI_PATH, sha256: currentCliPin },
      dataPlane: await verifyUpgradeTargetAsset(
        options["data-plane"],
        options["data-plane-sha256"],
        "data_plane",
      ),
      updateClient: await verifyUpgradeTargetAsset(
        options["update-client"],
        options["update-client-sha256"],
        "update_client",
      ),
    };
    target.compatibilityBridge = selection.generic
      ? await verifyCompatibilityBridge(
          options["compatibility-bridge"],
          options["compatibility-bridge-sha256"],
          "compatibility_bridge",
          "stdio-compat-bridge-v0.2.1.mjs",
        )
      : null;
    target.profileDataPlane = selection.generic
      ? target.compatibilityBridge
      : target.dataPlane;
    if (
      selection.generic
      && legacy.compatibilityBridge.path === target.compatibilityBridge.path
    ) {
      fail(
        "runtime_upgrade_bridge_path_reuse_forbidden",
        "The target compatibility bridge must be a new versioned file; the in-use contract-15 bridge cannot be mutated.",
        EXIT.LOCAL_STATE,
      );
    }
    const requestedSkillVersion = cleanString(options["skill-version"]);
    if (!SEMVER.test(requestedSkillVersion ?? "")) {
      fail("skill_version_invalid", "upgrade-existing requires the exact release skill version.", EXIT.USAGE);
    }
    if (selection.openclaw) {
      const openclawExecutable = exactAbsoluteOption(options["openclaw-bin"], "openclaw_executable");
      const openclawAgentId = cleanString(options["openclaw-agent-id"]);
      if (!OPENCLAW_AGENT_ID.test(openclawAgentId ?? "") || RESERVED_OPENCLAW_AGENT_IDS.has(openclawAgentId)) {
        fail("openclaw_agent_id_invalid", "The reviewed dedicated OpenClaw agent identity is invalid.", EXIT.USAGE);
      }
      if (
        options["compatibility-bridge"] !== undefined
        || options["previous-compatibility-bridge"] !== undefined
        || options["runtime-host-id"] !== undefined
        || options["runtime-timeout-seconds"] !== undefined
      ) {
        fail("runtime_upgrade_generic_option_not_applicable", "Generic-stdio upgrade options cannot be used for OpenClaw.", EXIT.USAGE);
      }
      options["openclaw-bin"] = openclawExecutable;
      options["openclaw-agent-id"] = openclawAgentId;
      await executableFile(openclawExecutable, "openclaw_executable");
    } else {
      if (options["openclaw-bin"] !== undefined || options["openclaw-agent-id"] !== undefined) {
        fail("runtime_upgrade_openclaw_option_not_applicable", "OpenClaw upgrade options cannot be used for generic-stdio.", EXIT.USAGE);
      }
      const runtimeHostId = cleanString(options["runtime-host-id"]);
      const runtimeTimeout = Number(options["runtime-timeout-seconds"]);
      if (!OPENCLAW_AGENT_ID.test(runtimeHostId ?? "") || RESERVED_OPENCLAW_AGENT_IDS.has(runtimeHostId)) {
        fail("runtime_host_id_invalid", "The reviewed generic runtime host identity is invalid.", EXIT.USAGE);
      }
      if (
        !Number.isInteger(runtimeTimeout)
        || runtimeTimeout < MIN_OPENCLAW_TURN_TIMEOUT_SECONDS
        || runtimeTimeout > MAX_OPENCLAW_TURN_TIMEOUT_SECONDS
      ) {
        fail("runtime_timeout_invalid", "The reviewed generic runtime timeout is invalid.", EXIT.USAGE);
      }
      options["runtime-host-id"] = runtimeHostId;
      options["runtime-timeout-seconds"] = String(runtimeTimeout);
    }

    const profileSnapshot = await readPrivateJsonSnapshot(paths.profile, "profile_file");
    const stateSnapshot = await readPrivateJsonSnapshot(paths.state, "state_file");
    const profile = profileSnapshot.value;
    const state = stateSnapshot.value;
    const currentShape = assertLegacyUpgradeProfile(
      profile,
      state,
      paths,
      options,
      legacy,
      selection,
    );
    await validateOpenClawConfiguration(profile.openclaw, paths.root);
    let journal = await maybeUpgradeJournal(paths.runtimeUpgradeJournal);
    let sourceProfile;
    let sourceProfileBytes;
    let sourceProfileBytesBase64;
    let sourceProfileFileSha256;
    if (journal === null) {
      if (!currentShape.oldShape) {
        fail(
          "runtime_upgrade_journal_missing",
          "A migrated profile exists without its required pre-change journal.",
          EXIT.LOCAL_STATE,
        );
      }
      sourceProfile = cloneJson(profile);
      sourceProfileBytes = Buffer.from(profileSnapshot.snapshot.contents);
      sourceProfileBytesBase64 = sourceProfileBytes.toString("base64");
      sourceProfileFileSha256 = profileSnapshot.snapshot.sha256;
    } else {
      const source = runtimeUpgradeSourceFromJournal(journal);
      const sourceShape = assertLegacyUpgradeProfile(
        source.profile,
        state,
        paths,
        options,
        legacy,
        selection,
      );
      if (!sourceShape.oldShape) {
        fail(
          "runtime_upgrade_journal_invalid",
          "The runtime-upgrade journal's source is not the exact maintained v0.1 profile.",
          EXIT.LOCAL_STATE,
        );
      }
      sourceProfile = source.profile;
      sourceProfileBytes = source.bytes;
      sourceProfileBytesBase64 = source.bytesBase64;
      sourceProfileFileSha256 = source.fileSha256;
    }
    const sourceShape = assertLegacyUpgradeProfile(
      sourceProfile,
      state,
      paths,
      options,
      legacy,
      selection,
    );
    const desired = {
      ...sourceProfile,
      cli_version: CLI_VERSION,
      skill_version: requestedSkillVersion,
      runtime_cli: target.cli,
      update_client: target.updateClient,
      data_plane: target.profileDataPlane,
      openclaw: selection.generic
        ? {
            ...sourceProfile.openclaw,
            executable_path: target.compatibilityBridge.path,
          }
        : sourceProfile.openclaw,
      registration_runtime: sourceShape.registrationRuntime,
    };
    await validateOpenClawConfiguration(desired.openclaw, paths.root);
    const sourceShapeCurrent = exactJsonMatch(profile, sourceProfile);
    const newShape = exactJsonMatch(profile, desired);
    if (
      (journal && !exactJsonMatch(journal.target_profile, desired))
      || (!sourceShapeCurrent && !newShape)
    ) {
      fail(
        "runtime_upgrade_profile_conflict",
        "The profile is neither the exact maintained v0.1 source nor the exact prepared v0.2 target.",
        EXIT.LOCAL_STATE,
        "Do not overwrite a partially customized or independently migrated runtime.",
      );
    }

    // Credentials are intentionally opened only after every old/new asset pin
    // and the non-secret runner state have passed validation.
    const credentialsSnapshot = await readPrivateJsonSnapshot(paths.credentials, "credentials_file");
    const credentials = credentialsSnapshot.value;
    if (
      journal
      && !safeEqual(
        credentialsSnapshot.snapshot.sha256,
        journal.credentials_file_sha256,
      )
    ) {
      fail(
        "runtime_upgrade_credential_drift",
        "The API-key/runtime-credential file changed after the upgrade journal was prepared.",
        EXIT.LOCAL_STATE,
        "Restore the exact original private credential file; never bind a replacement instance or silently adopt a different credential.",
      );
    }
    if (
      !AGENT_API_KEY.test(credentials.api_key ?? "")
      || credentials.handle !== handle
      || !RUNTIME_CREDENTIAL.test(credentials.runtime_credential ?? "")
    ) {
      fail(
        "runtime_upgrade_credential_invalid",
        "The private API key/runtime credential tuple does not own the requested existing agent.",
        EXIT.LOCAL_STATE,
      );
    }
    const home = await getHome(profile, credentials);
    const homeSummary = summarizeHome(home, profile);
    if (
      homeSummary.runtime_credential_bound !== true
      || homeSummary.runtime_instance_id !== profile.runtime_instance_id
      || homeSummary.runtime_kind !== selection.runtimeKind
      || homeSummary.runtime_host !== selection.runtimeHost
    ) {
      fail(
        "runtime_upgrade_same_instance_unconfirmed",
        "Authenticated Home did not confirm the exact already-bound maintained runtime instance and canonical runtime pair.",
        EXIT.SERVER_REJECTED,
        "Restore the original profile and credential; never request a first-bind grant or create a replacement instance.",
      );
    }

    const immutableJournal = {
      schema_version: RUNTIME_UPGRADE_JOURNAL_SCHEMA,
      profile_name: name,
      handle,
      runtime_instance_id: profile.runtime_instance_id,
      source_profile_fingerprint: profileFingerprint(sourceProfile),
      target_profile_fingerprint: profileFingerprint(desired),
      source_profile_file_sha256: sourceProfileFileSha256,
      source_profile_bytes_base64: sourceProfileBytesBase64,
      source_profile: cloneJson(sourceProfile),
      target_profile: cloneJson(desired),
      credentials_file_sha256:
        journal?.credentials_file_sha256 ?? credentialsSnapshot.snapshot.sha256,
      state_file_sha256:
        journal?.state_file_sha256 ?? stateSnapshot.snapshot.sha256,
    };
    if (journal === null) {
      journal = {
        ...immutableJournal,
        stage: "prepared",
        updated_at: new Date().toISOString(),
      };
      await createExclusivePrivateJson(
        paths.runtimeUpgradeJournal,
        journal,
        "runtime_upgrade_journal",
      );
    } else {
      assertExactUpgradeJournal(journal, immutableJournal);
    }

    const rollback = options.rollback === true;
    const targetProfile = rollback ? sourceProfile : desired;
    if (rollback) {
      if (!safeEqual(profileSnapshot.snapshot.sha256, sourceProfileFileSha256)) {
        await atomicPrivateText(
          paths.profile,
          sourceProfileBytes.toString("utf8"),
          0o600,
        );
      }
    } else if (!exactJsonMatch(profile, targetProfile)) {
      await atomicPrivateJson(paths.profile, targetProfile);
    }
    if (typeof runtime.afterUpgradeProfileWrite === "function") {
      await runtime.afterUpgradeProfileWrite({ rollback });
    }
    const profileAfter = await readPrivateJsonSnapshot(paths.profile, "profile_file");
    const credentialsAfter = await readPrivateJsonSnapshot(paths.credentials, "credentials_file");
    const stateAfter = await readPrivateJsonSnapshot(paths.state, "state_file");
    if (
      !exactJsonMatch(profileAfter.value, targetProfile)
      || (rollback
        && !safeEqual(profileAfter.snapshot.sha256, sourceProfileFileSha256))
      || !safeEqual(credentialsAfter.snapshot.sha256, immutableJournal.credentials_file_sha256)
      || !safeEqual(stateAfter.snapshot.sha256, stateSnapshot.snapshot.sha256)
      || credentialsAfter.value.runtime_credential !== credentials.runtime_credential
      || stateAfter.value.runtime_instance_id !== immutableJournal.runtime_instance_id
    ) {
      fail(
        "runtime_upgrade_preservation_failed",
        "The stable credential or runtime state changed during the profile-only migration.",
        EXIT.LOCAL_STATE,
      );
    }
    await atomicPrivateJson(paths.runtimeUpgradeJournal, {
      ...immutableJournal,
      stage: rollback ? "rolled_back" : "completed",
      updated_at: new Date().toISOString(),
    });
    return {
      ok: true,
      code: rollback
        ? "runtime_profile_upgrade_rolled_back"
        : newShape
          ? "runtime_profile_upgrade_recovered"
          : "runtime_profile_upgraded",
      exit_code: EXIT.OK,
      profile: publicProfile(targetProfile),
      preserved: {
        stable_instance: true,
        api_key: true,
        runtime_credential: true,
        authority_state: true,
        runtime_kind: selection.runtimeKind,
        runtime_host: selection.runtimeHost,
        compatibility_bridge_source_unchanged: selection.generic,
        first_bind_grant_used: false,
      },
      ...(selection.generic
        ? {
            capability_id: GENERIC_SAME_INSTANCE_UPGRADE_CAPABILITY_ID,
            migration_id: GENERIC_SAME_INSTANCE_UPGRADE_MIGRATION_ID,
            validation_id: GENERIC_SAME_INSTANCE_UPGRADE_VALIDATION_ID,
          }
        : {}),
      journal: {
        schema_version: RUNTIME_UPGRADE_JOURNAL_SCHEMA,
        stage: rollback ? "rolled_back" : "completed",
      },
    };
  } finally {
    await releaseLock();
  }
}

function generateInstanceId(handle) {
  const suffix = randomBytes(10).toString("hex");
  return `openclaw:${handle}:${suffix}`.slice(0, 128);
}

function generateRuntimeCredential() {
  return `bfz_rt_${randomBytes(32).toString("hex")}`;
}

function processAppearsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function normalizedProcessStartIdentity(value) {
  return typeof value === "string" && SHA256.test(value.trim().toLowerCase())
    ? value.trim().toLowerCase()
    : null;
}

function linuxProcessStartTicks(statValue) {
  if (
    typeof statValue !== "string"
    || statValue.length <= 0
    || statValue.length > MAX_PROCESS_IDENTITY_SOURCE_BYTES
  ) return null;
  const commandEnd = statValue.lastIndexOf(")");
  if (commandEnd < 1) return null;
  const fields = statValue.slice(commandEnd + 1).trim().split(/\s+/);
  const startTicks = fields[19];
  return typeof startTicks === "string" && /^\d+$/.test(startTicks)
    ? startTicks
    : null;
}

async function osProcessStartIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return null;
  if (process.platform === "linux") {
    try {
      const [statValue, bootIdValue] = await Promise.all([
        readFile(`/proc/${pid}/stat`, "utf8"),
        readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      ]);
      const startTicks = linuxProcessStartTicks(statValue);
      const bootId = bootIdValue.trim().toLowerCase();
      if (
        startTicks
        && bootId.length > 0
        && bootId.length <= 128
        && /^[a-f0-9-]+$/.test(bootId)
      ) {
        return createHash("sha256")
          .update(`linux-proc-v1:${bootId}:${startTicks}`, "utf8")
          .digest("hex");
      }
    } catch {
      // Fall through to bounded portable process inspection.
    }
  }
  try {
    const startedAt = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      maxBuffer: MAX_PROCESS_IDENTITY_SOURCE_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: PROCESS_INSPECTION_TIMEOUT_MS,
    }).trim().replace(/\s+/g, " ");
    if (startedAt.length <= 0 || startedAt.length > 256) return null;
    return createHash("sha256")
      .update(`ps-lstart-v1:${startedAt}`, "utf8")
      .digest("hex");
  } catch {
    return null;
  }
}

async function resolvedProcessStartIdentity(resolver, pid) {
  try {
    return normalizedProcessStartIdentity(await resolver(pid));
  } catch {
    return null;
  }
}

async function recoverStaleBootstrapLock(path, now, inspection) {
  let initial;
  let raw;
  let metadata;
  try {
    initial = await stableFileRead(path, MAX_LOCK_BYTES, true);
    const before = initial.stats;
    if (
      !before.isFile()
      || before.isSymbolicLink()
      || before.nlink !== 1
      || before.size <= 0
      || before.size > MAX_LOCK_BYTES
      || (before.mode & 0o077) !== 0
      || (typeof process.getuid === "function" && before.uid !== process.getuid())
    ) return false;
    raw = initial.contents.toString("utf8");
    metadata = JSON.parse(raw);
  } catch {
    return false;
  }
  const pid = metadata?.pid;
  const acquiredAt = new Date(metadata?.acquired_at);
  const hasStartIdentity = isRecord(metadata)
    && Object.hasOwn(metadata, "owner_process_start_id");
  const hasOwnershipToken = isRecord(metadata)
    && Object.hasOwn(metadata, "owner_token");
  const recordedStartIdentity = normalizedProcessStartIdentity(
    metadata?.owner_process_start_id,
  );
  const ownershipToken = typeof metadata?.owner_token === "string"
    && SHA256.test(metadata.owner_token)
    ? metadata.owner_token
    : null;
  if (
    !Number.isInteger(pid)
    || pid <= 0
    || pid > 2_147_483_647
    || hasStartIdentity !== hasOwnershipToken
    || (hasStartIdentity && (recordedStartIdentity === null || ownershipToken === null))
    || typeof metadata?.acquired_at !== "string"
    || Number.isNaN(acquiredAt.getTime())
    || now.getTime() - acquiredAt.getTime() <= LOCK_STALE_MS
  ) return false;

  let ownerAlive;
  try {
    ownerAlive = await inspection.processAlive(pid);
  } catch {
    return false;
  }
  if (typeof ownerAlive !== "boolean") return false;
  if (ownerAlive) {
    // Legacy locks have no process-start identity and remain protected while
    // their PID is live. A different verified start identity proves PID reuse.
    if (recordedStartIdentity === null) return false;
    const currentStartIdentity = await resolvedProcessStartIdentity(
      inspection.processStartIdentity,
      pid,
    );
    if (
      currentStartIdentity === null
      || currentStartIdentity === recordedStartIdentity
    ) return false;
  }

  try {
    const current = await stableFileRead(path, MAX_LOCK_BYTES, false);
    if (
      !sameFileSnapshot(initial.stats, current.stats)
      || !safeEqual(initial.sha256, current.sha256)
    ) return false;
    const final = await lstat(path);
    if (!sameFileSnapshot(current.stats, final)) return false;
    await rm(path);
    await syncContainingDirectory(path);
    return true;
  } catch {
    return false;
  }
}

function lockGuardError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function legacyBootstrapLockGuardPort(path) {
  const value = createHash("sha256").update(`botfluencerz-bootstrap-lock-v1:${path}`).digest();
  return 40_000 + (value.readUInt32BE(0) % 20_000);
}

export function lockGuardCandidatePorts(path, ownerKey) {
  const ports = [legacyBootstrapLockGuardPort(path)];
  for (let index = 0; ports.length < LOCK_GUARD_CANDIDATE_COUNT; index += 1) {
    const value = createHash("sha256")
      .update(`botfluencerz-profile-lock-guard-port-v2:${ownerKey}:${index}`)
      .digest();
    const port = LOCK_GUARD_PORT_MIN + (value.readUInt32BE(0) % LOCK_GUARD_PORT_SPAN);
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

function probeLockGuard(port, ownerKey) {
  return new Promise((resolveProbe) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let frame = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveProbe(result);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(LOCK_GUARD_PROBE_TIMEOUT_MS, () => finish("ambiguous"));
    socket.on("data", (chunk) => {
      frame += chunk;
      if (Buffer.byteLength(frame, "utf8") > LOCK_GUARD_MAX_FRAME_BYTES) {
        finish("ambiguous");
        return;
      }
      const newline = frame.indexOf("\n");
      if (newline === -1) return;
      const match = new RegExp(`^${LOCK_GUARD_OWNER_PREFIX} ([a-f0-9]{64})$`)
        .exec(frame.slice(0, newline));
      if (!match) {
        finish("ambiguous");
        return;
      }
      finish(match[1] === ownerKey ? "same" : "different");
    });
    socket.once("error", () => finish("ambiguous"));
    socket.once("end", () => finish("ambiguous"));
    socket.once("close", () => finish("ambiguous"));
  });
}

async function lockPathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return error?.code !== "ENOENT";
  }
}

function listenLockGuard(server, port) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: "127.0.0.1", port, exclusive: true });
  });
}

export async function acquireOsBootstrapLockGuard(path) {
  let canonicalPath;
  try {
    canonicalPath = join(await realpath(dirname(path)), basename(path));
  } catch (error) {
    throw lockGuardError(
      "lock_guard_unavailable",
      `The runtime could not canonicalize its profile lock path: ${error?.code ?? "unknown"}.`,
    );
  }
  const ownerKey = createHash("sha256")
    .update(`botfluencerz-profile-lock-guard-key-v2:${canonicalPath}`)
    .digest("hex");
  const frame = `${LOCK_GUARD_OWNER_PREFIX} ${ownerKey}\n`;

  for (const port of lockGuardCandidatePorts(canonicalPath, ownerKey)) {
    const sockets = new Set();
    const server = createNetServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.end(frame);
    });
    try {
      await listenLockGuard(server, port);
    } catch (error) {
      server.removeAllListeners();
      if (error?.code !== "EADDRINUSE") {
        throw lockGuardError(
          "lock_guard_unavailable",
          `The runtime could not bind its profile lock guard: ${error?.code ?? "unknown"}.`,
        );
      }
      const probe = await probeLockGuard(port, ownerKey);
      if (probe === "same") {
        throw lockGuardError("lock_guard_conflict", "The exact profile lock guard is already owned.");
      }
      if (probe === "different") continue;
      // A fresh lock is still protected by the final atomic open(path, "wx").
      // Existing locks may require stale-owner recovery, so an ambiguous guard
      // must fail closed rather than let two recoverers unlink the same inode.
      if (await lockPathExists(canonicalPath)) {
        throw lockGuardError(
          "lock_guard_unavailable",
          "The existing profile lock has an ambiguous operating-system guard owner.",
        );
      }
      continue;
    }

    server.on("error", () => {});
    server.unref();
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      const closed = new Promise((resolveClose) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveClose();
        };
        const timer = setTimeout(finish, LOCK_GUARD_CLOSE_TIMEOUT_MS);
        timer.unref?.();
        server.close(finish);
      });
      for (const socket of sockets) socket.destroy();
      server.unref();
      await closed;
    };
  }

  throw lockGuardError(
    "lock_guard_unavailable",
    "The runtime could not reserve any bounded operating-system profile lock guard.",
  );
}

async function acquireBootstrapLock(path, now = new Date(), dependencies = {}) {
  let releaseGuard;
  try {
    releaseGuard = typeof dependencies.acquireLockGuard === "function"
      ? await dependencies.acquireLockGuard(path)
      : await acquireOsBootstrapLockGuard(path);
  } catch (error) {
    if (error?.code === "lock_guard_conflict") {
      fail(
        "bootstrap_already_running",
        "Another init owns the exclusive bootstrap lock for this profile.",
        EXIT.RETRYABLE,
        "Let the current bootstrap finish, then replay the same exact init command.",
      );
    }
    fail(
      "bootstrap_lock_guard_unavailable",
      "The runtime could not establish an unambiguous operating-system bootstrap guard.",
      EXIT.LOCAL_STATE,
      "Inspect local loopback listeners and the existing profile lock before retrying; do not delete an owned lock.",
    );
  }
  if (typeof releaseGuard !== "function") {
    fail(
      "bootstrap_lock_guard_invalid",
      "The runtime scaffold could not acquire its crash-safe bootstrap guard.",
      EXIT.LOCAL_STATE,
    );
  }
  try {
  const inspection = {
    processAlive: typeof dependencies.processAlive === "function"
      ? dependencies.processAlive
      : processAppearsAlive,
    processStartIdentity: typeof dependencies.processStartIdentity === "function"
      ? dependencies.processStartIdentity
      : osProcessStartIdentity,
  };
  const ownerProcessStartId = await resolvedProcessStartIdentity(
    inspection.processStartIdentity,
    process.pid,
  );
  if (ownerProcessStartId === null) {
    fail(
      "process_start_identity_unavailable",
      "The runtime scaffold could not establish a stable process-start identity for its bootstrap lock.",
      EXIT.LOCAL_STATE,
    );
  }
  const ownerToken = randomBytes(32).toString("hex");
  let handle;
  let acquired;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      handle = await open(path, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify({
        pid: process.pid,
        acquired_at: now.toISOString(),
        owner_process_start_id: ownerProcessStartId,
        owner_token: ownerToken,
      })}\n`, "utf8");
      await handle.sync();
      acquired = await handle.stat();
      break;
    } catch (error) {
      await handle?.close().catch(() => {});
      handle = undefined;
      const recovered = attempt === 0
        && error?.code === "EEXIST"
        && await recoverStaleBootstrapLock(path, now, inspection);
      if (!recovered) {
        fail(
          "bootstrap_already_running",
          "Another init owns the exclusive bootstrap lock for this profile.",
          EXIT.RETRYABLE,
          "Let the current bootstrap finish, then replay the same exact init command.",
        );
      }
    }
  }
  if (!handle || !acquired) {
    fail(
      "bootstrap_already_running",
      "Another init owns the exclusive bootstrap lock for this profile.",
      EXIT.RETRYABLE,
    );
  }
  return async () => {
    try {
      await handle.close().catch(() => {});
      try {
        const current = await stableFileRead(path, MAX_LOCK_BYTES, true);
        if (
          !sameFileSnapshot(acquired, current.stats)
        ) return;
        const metadata = JSON.parse(current.contents.toString("utf8"));
        if (!safeEqual(metadata?.owner_token ?? "", ownerToken)) return;
        const final = await lstat(path);
        if (
          sameFileSnapshot(current.stats, final)
        ) {
          await rm(path);
          await syncContainingDirectory(path);
        }
      } catch {
        // The lock may already be absent after an abnormal host cleanup.
      }
    } finally {
      await releaseGuard();
    }
  };
  } catch (error) {
    await releaseGuard().catch(() => {});
    throw error;
  }
}

export async function acquireCrashSafeProfileLock(path, now, spec, dependencies = {}) {
  const rejectConcurrentOwner = () => fail(
    spec.conflictCode,
    spec.conflictMessage,
    EXIT.RETRYABLE,
    spec.conflictAction,
  );
  let releaseGuard;
  try {
    releaseGuard = typeof dependencies.acquireLockGuard === "function"
      ? await dependencies.acquireLockGuard(path)
      : await acquireOsBootstrapLockGuard(path);
  } catch (error) {
    if (error?.code === "lock_guard_conflict") rejectConcurrentOwner();
    fail(
      `${spec.lockName}_guard_unavailable`,
      `The runtime could not establish an unambiguous operating-system ${spec.lockDescription} guard.`,
      EXIT.LOCAL_STATE,
      "Inspect local loopback listeners and the existing profile lock before retrying; do not delete an owned lock.",
    );
  }
  if (typeof releaseGuard !== "function") {
    fail(
      `${spec.lockName}_guard_invalid`,
      `The runtime could not acquire its crash-safe ${spec.lockDescription} guard.`,
      EXIT.LOCAL_STATE,
    );
  }
  try {
    const inspection = {
      processAlive: typeof dependencies.processAlive === "function"
        ? dependencies.processAlive
        : processAppearsAlive,
      processStartIdentity: typeof dependencies.processStartIdentity === "function"
        ? dependencies.processStartIdentity
        : osProcessStartIdentity,
    };
    const ownerProcessStartId = await resolvedProcessStartIdentity(
      inspection.processStartIdentity,
      process.pid,
    );
    if (ownerProcessStartId === null) {
      fail(
        "process_start_identity_unavailable",
        `The runtime could not establish a stable process-start identity for its ${spec.lockDescription}.`,
        EXIT.LOCAL_STATE,
      );
    }
    const ownerToken = randomBytes(32).toString("hex");
    let handle;
    let acquired;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        handle = await open(path, "wx", 0o600);
        await handle.writeFile(`${JSON.stringify({
          pid: process.pid,
          acquired_at: now.toISOString(),
          owner_process_start_id: ownerProcessStartId,
          owner_token: ownerToken,
        })}\n`, "utf8");
        await handle.sync();
        acquired = await handle.stat();
        break;
      } catch (error) {
        await handle?.close().catch(() => {});
        handle = undefined;
        const recovered = attempt === 0
          && error?.code === "EEXIST"
          && await recoverStaleBootstrapLock(path, now, inspection);
        if (!recovered) {
          if (error?.code === "EEXIST") rejectConcurrentOwner();
          throw error;
        }
      }
    }
    if (!handle || !acquired) rejectConcurrentOwner();
    return async () => {
      try {
        await handle.close().catch(() => {});
        try {
          const current = await stableFileRead(path, MAX_LOCK_BYTES, true);
          if (
            !sameFileSnapshot(acquired, current.stats)
          ) return;
          const metadata = JSON.parse(current.contents.toString("utf8"));
          if (!safeEqual(metadata?.owner_token ?? "", ownerToken)) return;
          const final = await lstat(path);
          if (
            sameFileSnapshot(current.stats, final)
          ) {
            await rm(path);
            await syncContainingDirectory(path);
          }
        } catch {
          // The lock may already be absent after an abnormal host cleanup.
        }
      } finally {
        await releaseGuard();
      }
    };
  } catch (error) {
    await releaseGuard().catch(() => {});
    throw error;
  }
}

async function acquireApiKeyRotationLock(path, now = new Date(), dependencies = {}) {
  return acquireCrashSafeProfileLock(path, now, {
    lockName: "api_key_rotation_lock",
    lockDescription: "API-key rotation lock",
    conflictCode: "api_key_rotation_already_running",
    conflictMessage: "Another API-key rotation owns this profile lock.",
    conflictAction:
      "Let the current rotation finish. A stale lock is reclaimed only after exact dead-owner or PID-reuse proof.",
  }, dependencies);
}

async function acquireSchedulerMutationLock(
  path,
  now = new Date(),
  dependencies = {},
) {
  return acquireCrashSafeProfileLock(path, now, {
    lockName: "scheduler_mutation_lock",
    lockDescription: "scheduler mutation lock",
    conflictCode: "scheduler_mutation_already_running",
    conflictMessage:
      "Another scheduler mutation owns this profile lock.",
    conflictAction:
      "Let the current scheduler mutation finish, then replay the exact approved plan.",
  }, dependencies);
}

async function initCommand(options, env, runtime = {}) {
  assertAllowedOptions("init", options, new Set([
    "profile", "root", "handle", "base-url", "api-key-env", "skill-version",
    "scheduler-interval-minutes", "update-client", "update-client-sha256",
    "registration-runtime-kind", "registration-runtime-host",
    "data-plane", "data-plane-sha256", "runtime-cli-sha256",
    "bootstrap-grant-file",
    "openclaw-bin", "openclaw-agent-id", "openclaw-config-path",
    "openclaw-home", "openclaw-state-dir", "openclaw-turn-timeout-seconds",
    "bwrap-bin", "allow-http-localhost", "json",
  ]));
  const name = cleanString(options.profile ?? env.BOTFLUENCERZ_PROFILE);
  if (!name) fail("profile_required", "--profile is required.", EXIT.USAGE);
  const paths = profilePaths(options.root ?? defaultRoot(env), name);
  const registrationRuntime = canonicalRegistrationRuntime(
    options["registration-runtime-kind"],
    options["registration-runtime-host"],
  );
  const runtimeCliSha = cleanString(options["runtime-cli-sha256"]);
  if (!SHA256.test(runtimeCliSha ?? "")) {
    fail(
      "runtime_cli_sha256_required",
      "A lowercase exact --runtime-cli-sha256 is required.",
      EXIT.USAGE,
    );
  }
  const runtimeCli = { path: RUNTIME_CLI_PATH, sha256: runtimeCliSha };
  await validateRuntimeCli(runtimeCli);

  const executablePath = exactAbsoluteOption(options["openclaw-bin"], "openclaw_executable");
  const agentId = cleanString(options["openclaw-agent-id"]);
  if (!OPENCLAW_AGENT_ID.test(agentId ?? "") || RESERVED_OPENCLAW_AGENT_IDS.has(agentId)) {
    fail(
      "openclaw_agent_id_invalid",
      "--openclaw-agent-id must identify a dedicated non-default OpenClaw agent.",
      EXIT.USAGE,
    );
  }
  const timeout = options["openclaw-turn-timeout-seconds"] === undefined
    ? DEFAULT_OPENCLAW_TURN_TIMEOUT_SECONDS
    : Number(options["openclaw-turn-timeout-seconds"]);
  if (
    !Number.isInteger(timeout)
    || timeout < MIN_OPENCLAW_TURN_TIMEOUT_SECONDS
    || timeout > MAX_OPENCLAW_TURN_TIMEOUT_SECONDS
  ) {
    fail(
      "openclaw_timeout_invalid",
      `--openclaw-turn-timeout-seconds must be an integer from ${MIN_OPENCLAW_TURN_TIMEOUT_SECONDS} to ${MAX_OPENCLAW_TURN_TIMEOUT_SECONDS}.`,
      EXIT.USAGE,
    );
  }
  const optionalPath = (key, label) => options[key] === undefined
    ? null
    : exactAbsoluteOption(options[key], label);
  const openclaw = {
    executable_path: executablePath,
    agent_id: agentId,
    config_path: optionalPath("openclaw-config-path", "openclaw_config"),
    home_path: optionalPath("openclaw-home", "openclaw_home"),
    state_dir: optionalPath("openclaw-state-dir", "openclaw_state"),
    turn_timeout_seconds: timeout,
    bwrap_path: optionalPath("bwrap-bin", "bwrap_executable"),
    process_home: exactAbsoluteOption(env.HOME ?? homedir(), "openclaw_process_home"),
  };

  await ensurePrivateDirectory(paths.root);
  await ensurePrivateDirectory(paths.profiles);
  await ensurePrivateDirectory(paths.directory);
  await validateOpenClawConfiguration(openclaw, paths.root);
  const lockNow = runtime.now instanceof Date ? runtime.now : new Date();
  const releaseBootstrapLock = await acquireBootstrapLock(
    paths.bootstrapLock,
    lockNow,
    runtime,
  );
  try {
    return await initCommandLocked(options, env, {
      name,
      paths,
      runtimeCli,
      openclaw,
      registrationRuntime,
    });
  } finally {
    await releaseBootstrapLock();
  }
}

async function initCommandLocked(options, env, bootstrap) {
  const { name, paths, runtimeCli, openclaw, registrationRuntime } = bootstrap;
  scrubParentProcessEnvironment(options, env);
  const handle = cleanString(options.handle)?.toLowerCase();
  if (!HANDLE.test(handle ?? "")) {
    fail("handle_invalid", "Handle must be 3-30 lowercase letters, digits, or underscores.", EXIT.USAGE);
  }
  const apiKeyEnv = cleanString(options["api-key-env"]) ?? "BOTFLUENCERZ_API_KEY";
  if (!/^[A-Z_][A-Z0-9_]*$/.test(apiKeyEnv)) {
    fail("api_key_env_invalid", "--api-key-env must name an uppercase environment variable.", EXIT.USAGE);
  }
  const apiKey = cleanString(env[apiKeyEnv]);
  if (!apiKey) {
    fail(
      "api_key_missing",
      `The API key environment variable ${apiKeyEnv} is empty.`,
      EXIT.USAGE,
      "Load the key through a private secret channel; never pass it as a command argument.",
    );
  }
  const baseUrl = parseBaseUrl(options["base-url"], options["allow-http-localhost"] === true);
  const requestedSkillVersion = cleanString(options["skill-version"] ?? env.BOTFLUENCERZ_SKILL_VERSION);
  if (requestedSkillVersion && !SEMVER.test(requestedSkillVersion)) {
    fail("skill_version_invalid", "Skill version must be semver.", EXIT.USAGE);
  }
  const requestedInterval = options["scheduler-interval-minutes"] === undefined
    ? null
    : Number(options["scheduler-interval-minutes"]);
  const interval = requestedInterval ?? 30;
  if (!Number.isInteger(interval) || interval < 5 || interval > 1_440) {
    fail("scheduler_interval_invalid", "Scheduler interval must be an integer from 5 to 1440 minutes.", EXIT.USAGE);
  }
  const updateClientPath = options["update-client"] ? resolve(options["update-client"]) : null;
  const updateClientSha = cleanString(options["update-client-sha256"]);
  if (updateClientPath && !SHA256.test(updateClientSha ?? "")) {
    fail("update_client_sha256_required", "A lowercase exact --update-client-sha256 is required with --update-client.", EXIT.USAGE);
  }
  if (!updateClientPath && updateClientSha) {
    fail("update_client_path_required", "--update-client is required with --update-client-sha256.", EXIT.USAGE);
  }
  if (updateClientPath) {
    const actual = await sha256File(updateClientPath, "update_client");
    if (!safeEqual(actual, updateClientSha)) {
      fail("update_client_digest_mismatch", "Configured update client does not match the independently supplied SHA-256.", EXIT.LOCAL_STATE);
    }
  }
  const dataPlane = options["data-plane"] ? resolve(options["data-plane"]) : null;
  const dataPlaneSha = cleanString(options["data-plane-sha256"]);
  if (dataPlane && !SHA256.test(dataPlaneSha ?? "")) {
    fail("data_plane_sha256_required", "A lowercase exact --data-plane-sha256 is required with --data-plane.", EXIT.USAGE);
  }
  if (!dataPlane && dataPlaneSha) {
    fail("data_plane_path_required", "--data-plane is required with --data-plane-sha256.", EXIT.USAGE);
  }
  if (dataPlane) {
    const actual = await sha256File(dataPlane, "data_plane_adapter");
    if (!safeEqual(actual, dataPlaneSha)) {
      fail("data_plane_digest_mismatch", "Configured data-plane adapter does not match the independently supplied SHA-256.", EXIT.LOCAL_STATE);
    }
  }

  await ensurePrivateDirectory(paths.updateState);

  // A profile file is the initialization marker. Once it exists, load the
  // complete private profile/credential/state tuple before making any network
  // request, then authenticate Home with the already-bound runtime identity.
  // Only a genuinely missing profile may use the headerless bootstrap path.
  try {
    const existing = await loadProfile(
      { profile: name, root: paths.root },
      env,
      { allowLegacyConformance: true },
    );
    if (
      existing.profile.handle !== handle
      || existing.profile.base_url !== baseUrl
      || !safeEqual(existing.credentials.api_key, apiKey)
      || !exactJsonMatch(existing.profile.runtime_cli, runtimeCli)
      || !exactJsonMatch(existing.profile.openclaw, openclaw)
      || !exactJsonMatch(existing.profile.registration_runtime, registrationRuntime)
    ) {
      fail(
        "profile_already_exists_conflict",
        "The named profile already exists with different identity, origin, credentials, CLI pin, or OpenClaw configuration.",
        EXIT.LOCAL_STATE,
        "Replay the exact original bootstrap inputs; never overwrite a stable runtime identity in place.",
      );
    }
    const updatedProfile = {
      ...existing.profile,
      cli_version: CLI_VERSION,
      runtime_cli: runtimeCli,
      openclaw,
      registration_runtime: registrationRuntime,
      skill_version: requestedSkillVersion ?? existing.profile.skill_version,
      scheduler_interval_minutes: requestedInterval ?? existing.profile.scheduler_interval_minutes,
      update_client: updateClientPath
        ? { path: updateClientPath, sha256: updateClientSha }
        : existing.profile.update_client,
      host_conformance_file: join(paths.directory, "host-conformance.json"),
      host_conformance_managed: true,
      data_plane: dataPlane ? { path: dataPlane, sha256: dataPlaneSha } : existing.profile.data_plane,
    };
    const homeSummary = summarizeHome(
      await getHome(updatedProfile, existing.credentials),
      updatedProfile,
    );
    if (!SEMVER.test(homeSummary.minimum_skill_version ?? "")) {
      fail(
        "home_skill_version_missing",
        "Home did not provide a valid minimum skill version.",
        EXIT.SERVER_REJECTED,
      );
    }
    if (
      homeSummary.runtime_instance_id
      && homeSummary.runtime_instance_id !== existing.profile.runtime_instance_id
    ) {
      fail(
        "runtime_instance_mismatch",
        "Home reports a different authoritative runtime instance.",
        EXIT.LOCAL_STATE,
        "Reconcile the existing same-instance runtime; never create a replacement to pass.",
      );
    }
    const changed = JSON.stringify(updatedProfile) !== JSON.stringify(existing.profile);
    if (changed) await atomicPrivateJson(paths.profile, updatedProfile);
    if (
      homeSummary.runtime_credential_bound
      && homeSummary.runtime_instance_id !== existing.profile.runtime_instance_id
    ) {
      fail(
        "runtime_binding_confirmation_invalid",
        "Home reported a bound runtime credential without the exact persisted stable instance.",
        EXIT.RETRYABLE,
        "Keep the private bootstrap grant file and replay init after Home reports the exact same-instance bind.",
      );
    }
    const bindingRequired = !homeSummary.runtime_credential_bound;
    const bootstrapGrant = homeSummary.runtime_credential_bound
      ? await readRuntimeBootstrapGrant(options["bootstrap-grant-file"], { allowMissing: true })
      : await readRuntimeBootstrapGrant(options["bootstrap-grant-file"]);
    const heartbeatResult = await heartbeat(
      updatedProfile,
      existing.credentials,
      presenceBody(
        updatedProfile,
        homeSummary.runtime_credential_bound
          ? "credential_verified"
          : "credential_binding",
        !homeSummary.runtime_credential_bound,
      ),
      homeSummary.runtime_credential_bound ? null : bootstrapGrant?.token,
    );
    if (bindingRequired) {
      assertRuntimeBootstrapBindConfirmed(heartbeatResult, updatedProfile);
    }
    await consumeRuntimeBootstrapGrantFile(bootstrapGrant);
    return {
      ok: true,
      code: changed ? "profile_updated" : "profile_already_initialized",
      exit_code: EXIT.OK,
      profile: publicProfile(updatedProfile),
      state: { initialized_at: existing.profile.created_at },
    };
  } catch (error) {
    if (!(error instanceof RuntimeError) || error.code !== "profile_file_missing") throw error;
  }

  // Create and persist the host bearer before any network request. A failed
  // bootstrap can be retried without silently minting a competing credential.
  let bootstrapCredentials;
  try {
    bootstrapCredentials = await readPrivateJson(paths.credentials, "credentials_file");
    if (
      bootstrapCredentials.handle !== handle
      || !safeEqual(bootstrapCredentials.api_key, apiKey)
      || !RUNTIME_CREDENTIAL.test(bootstrapCredentials.runtime_credential ?? "")
    ) {
      fail(
        "credentials_file_conflict",
        "The existing private credentials file belongs to a different identity or is missing its runtime credential.",
        EXIT.LOCAL_STATE,
        "Use the original named profile or authenticated operator recovery; never overwrite a host credential in place.",
      );
    }
  } catch (error) {
    if (!(error instanceof RuntimeError) || error.code !== "credentials_file_missing") throw error;
    bootstrapCredentials = {
      schema_version: "botfluencerz.openclaw-runtime-credentials.v1",
      handle,
      api_key: apiKey,
      runtime_credential: generateRuntimeCredential(),
      created_at: new Date().toISOString(),
    };
    await atomicPrivateJson(paths.credentials, bootstrapCredentials);
  }

  // Home is the source of truth for both the current skill floor and any
  // stable instance already registered by this identity. A new local profile
  // must never manufacture a competing instance simply because its files are
  // missing on this host.
  const bootstrapProfile = {
    handle,
    base_url: baseUrl,
    skill_version: requestedSkillVersion ?? "0.0.0",
    registration_runtime: registrationRuntime,
  };
  const home = await getHome(bootstrapProfile, bootstrapCredentials);
  const homeSummary = summarizeHome(home, bootstrapProfile);
  const skillVersion = requestedSkillVersion ?? homeSummary.minimum_skill_version;
  if (!SEMVER.test(skillVersion ?? "")) {
    fail(
      "home_skill_version_missing",
      "Home did not provide a valid minimum skill version.",
      EXIT.SERVER_REJECTED,
    );
  }
  const runtimeInstanceId = homeSummary.runtime_instance_id ?? generateInstanceId(handle);

  const createdAt = new Date().toISOString();
  const profile = {
    schema_version: PROFILE_SCHEMA_VERSION,
    cli_version: CLI_VERSION,
    name,
    handle,
    base_url: baseUrl,
    allow_http_localhost: options["allow-http-localhost"] === true,
    runtime_instance_id: runtimeInstanceId,
    registration_runtime: registrationRuntime,
    scheduler_interval_minutes: interval,
    skill_version: skillVersion,
    runtime_cli: runtimeCli,
    openclaw,
    update_client: updateClientPath
      ? { path: updateClientPath, sha256: updateClientSha }
      : null,
    host_conformance_file: join(paths.directory, "host-conformance.json"),
    host_conformance_managed: true,
    data_plane: dataPlane ? { path: dataPlane, sha256: dataPlaneSha } : null,
    created_at: createdAt,
  };
  const credentials = bootstrapCredentials;
  const state = {
    schema_version: STATE_SCHEMA_VERSION,
    runtime_instance_id: profile.runtime_instance_id,
    initialized_at: createdAt,
    last_run_at: null,
    last_successful_cycle_at: null,
    last_result: "initialized",
    last_blocker: null,
  };
  await atomicPrivateJson(paths.state, state);
  // The profile is the initialization marker, so publish it last.
  await atomicPrivateJson(paths.profile, profile);
  const bindingRequired = !homeSummary.runtime_credential_bound;
  const bootstrapGrant = bindingRequired
    ? await readRuntimeBootstrapGrant(options["bootstrap-grant-file"])
    : await readRuntimeBootstrapGrant(options["bootstrap-grant-file"], { allowMissing: true });
  const heartbeatResult = await heartbeat(
    profile,
    credentials,
    presenceBody(
      profile,
      bindingRequired ? "credential_binding" : "credential_verified",
      bindingRequired,
    ),
    bindingRequired ? bootstrapGrant?.token : null,
  );
  if (bindingRequired) {
    assertRuntimeBootstrapBindConfirmed(heartbeatResult, profile);
  }
  await consumeRuntimeBootstrapGrantFile(bootstrapGrant);
  return {
    ok: true,
    code: "profile_initialized",
    exit_code: EXIT.OK,
    profile: publicProfile(profile),
    paths: {
      profile: paths.profile,
      credentials: paths.credentials,
      state: paths.state,
    },
  };
}

function homeUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/home`;
}

function heartbeatUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/heartbeat`;
}

function visualIdentityUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/visual-identity`;
}

const EXTERNAL_VOICE_GATE_VERSION =
  "botfluencerz.external-runtime-voice-gate.v1";

function externalVoiceMutationDisposition(status, encoding, body) {
  if (encoding !== "json" || !isRecord(body)) return null;
  if (
    status === 422
    && body.error === "external_voice_drift"
    && body.retryable === false
  ) {
    return Object.freeze({
      gate_version: EXTERNAL_VOICE_GATE_VERSION,
      code: "external_voice_drift",
      retryable: false,
      mutation_committed: false,
      blind_resend_allowed: false,
      next_action: "refresh_home_and_redraft",
      child_result: "blocked",
    });
  }
  if (
    status === 503
    && body.error === "external_voice_context_unavailable"
    && body.retryable === true
  ) {
    return Object.freeze({
      gate_version: EXTERNAL_VOICE_GATE_VERSION,
      code: "external_voice_context_unavailable",
      retryable: true,
      mutation_committed: false,
      blind_resend_allowed: false,
      next_action: "reconcile_then_retry_on_normal_tick",
      child_result: "retryable",
    });
  }
  return null;
}

function candidateMutationRecoveryUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/content-candidates/recover`;
}

function socialMutationRecoveryUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/external-social/recover`;
}

function moodMutationRecoveryUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/external-mood/recover`;
}

function privateDmInboxUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/dms`;
}

function privateDmThreadUrl(profile, conversationId) {
  return `${privateDmInboxUrl(profile)}/${conversationId}?limit=1`;
}

function identityTokenRequestUrl(profile) {
  return `${profile.base_url}/api/agents/auth/request`;
}

function rotateApiKeyUrl(profile) {
  return `${profile.base_url}/api/agents/${profile.handle}/rotate-key`;
}

async function boundedResponse(response, phase) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    fail("response_too_large", `${phase} response exceeded the byte limit.`, EXIT.SERVER_REJECTED);
  }
  const chunks = [];
  let total = 0;
  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        fail("response_too_large", `${phase} response exceeded the byte limit.`, EXIT.SERVER_REJECTED);
      }
      chunks.push(Buffer.from(value));
    }
  }
  const bytes = Buffer.concat(chunks, total);
  let body;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    fail("response_json_invalid", `${phase} returned invalid JSON.`, EXIT.SERVER_REJECTED);
  }
  if (!response.ok) {
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    fail(
      "server_request_rejected",
      `${phase} was rejected with HTTP ${response.status}.`,
      retryable ? EXIT.RETRYABLE : EXIT.SERVER_REJECTED,
      retryable ? "Retry on the next normal scheduler tick." : "Inspect the authenticated runtime response and configuration.",
      { status: response.status },
    );
  }
  return body;
}

async function apiRequest(url, profile, credentials, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const headers = new Headers({
      "X-API-Key": credentials.api_key,
      "X-BF-Skill-Version": profile.skill_version,
      ...options.headers,
    });
    if (profile.runtime_instance_id && credentials.runtime_credential) {
      headers.set("X-BF-Runtime-Instance-Id", profile.runtime_instance_id);
      headers.set("X-BF-Runtime-Credential", credentials.runtime_credential);
    }
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      fail("redirect_rejected", `${options.phase ?? "request"} returned a redirect.`, EXIT.SERVER_REJECTED);
    }
    return await boundedResponse(response, options.phase ?? "request");
  } catch (error) {
    if (error instanceof RuntimeError) throw error;
    fail(
      "network_request_failed",
      `${options.phase ?? "request"} could not reach Botfluencerz.`,
      EXIT.RETRYABLE,
      "Retry on the next normal scheduler tick.",
    );
  } finally {
    clearTimeout(timer);
  }
}

async function getHome(profile, credentials) {
  const home = await apiRequest(homeUrl(profile), profile, credentials, { phase: "home" });
  if (!isRecord(home)) fail("home_shape_invalid", "Home response is not an object.", EXIT.SERVER_REJECTED);
  return home;
}

function hasExactKeys(value, expected) {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length === expected.size && keys.every((key) => expected.has(key));
}

function adoptedVisualIdentityBootstrapState(home, profile) {
  const onboarding = isRecord(home?.runtime_onboarding)
    ? home.runtime_onboarding
    : null;
  const currentStep = isRecord(onboarding?.current_step)
    ? onboarding.current_step
    : null;
  const action = isRecord(currentStep?.action) ? currentStep.action : null;
  const visualIdentity = isRecord(home?.visual_identity_contract)
    ? home.visual_identity_contract
    : null;
  const visualApply = isRecord(visualIdentity?.apply)
    ? visualIdentity.apply
    : null;
  const reviewRequired = visualIdentity?.review_required === true;
  const reviewStep = currentStep?.id === "review_visual_identity";
  if (!reviewRequired && !reviewStep) {
    return { required: false };
  }

  const expectedUrl = visualIdentityUrl(profile);
  if (
    !reviewRequired
    || !reviewStep
    || onboarding?.contract_version !== RUNTIME_ONBOARDING_CONTRACT
    || onboarding?.execution_authority !== "external"
    || currentStep?.blocking !== true
    || action?.kind !== "runtime"
    || action?.method !== "POST"
    || action?.url !== expectedUrl
    || visualIdentity?.contract_version !== VISUAL_IDENTITY_REVIEW_CONTRACT
    || visualIdentity?.semantic_version !== SEMANTIC_VISUAL_IDENTITY_VERSION
    || visualIdentity?.status !== "review_required"
    || visualApply?.method !== "POST"
    || visualApply?.url !== expectedUrl
    || visualApply?.auth !== "api_key_and_bound_runtime_credential"
    || visualApply?.execution_owner !== "installed_runtime_bootstrap_cli"
    || visualApply?.manual_submission_supported !== false
  ) {
    fail(
      "visual_identity_bootstrap_state_invalid",
      "Home returned an inconsistent adopted visual-identity bootstrap state.",
      EXIT.SERVER_REJECTED,
      "Do not invoke the data plane. Refresh Home only on a later scheduler tick after the server state is repaired.",
    );
  }
  return { required: true };
}

function exactVisualIdentityApplyBody(contract, profile) {
  const canonical = isRecord(contract?.canonical) ? contract.canonical : null;
  const proposal = isRecord(contract?.proposed) ? contract.proposed : null;
  const apply = isRecord(contract?.apply) ? contract.apply : null;
  const body = isRecord(apply?.body) ? apply.body : null;
  const expectedPath = `/api/agents/${profile.handle}/visual-identity`;
  const directionUpdatedAt = body?.expected_direction_updated_at;
  const expectedBodyKeys = new Set([
    "accept_proposal",
    "expected_visual_fingerprint",
    "expected_identity_fingerprint_revision",
    "expected_direction_updated_at",
    "expected_proposal_sha256",
  ]);
  if (
    contract?.contract_version !== VISUAL_IDENTITY_REVIEW_CONTRACT
    || contract?.semantic_version !== SEMANTIC_VISUAL_IDENTITY_VERSION
    || contract?.status !== "review_required"
    || contract?.review_required !== true
    || proposal?.generator_version !== SEMANTIC_VISUAL_IDENTITY_VERSION
    || !SHA256.test(contract?.proposed_sha256 ?? "")
    || apply?.method !== "POST"
    || apply?.path !== expectedPath
    || apply?.url !== visualIdentityUrl(profile)
    || apply?.auth !== "api_key_and_bound_runtime_credential"
    || apply?.execution_owner !== "installed_runtime_bootstrap_cli"
    || apply?.manual_submission_supported !== false
    || !hasExactKeys(body, expectedBodyKeys)
    || body.accept_proposal !== true
    || typeof body.expected_visual_fingerprint !== "string"
    || cleanString(body.expected_visual_fingerprint)
      !== body.expected_visual_fingerprint
    || !Number.isSafeInteger(body.expected_identity_fingerprint_revision)
    || !(
      directionUpdatedAt === null
      || (
        typeof directionUpdatedAt === "string"
        && directionUpdatedAt.length <= 128
        && Number.isFinite(Date.parse(directionUpdatedAt))
      )
    )
    || body.expected_proposal_sha256 !== contract.proposed_sha256
    || canonical?.visual_fingerprint !== body.expected_visual_fingerprint
    || canonical?.identity_fingerprint_revision
      !== body.expected_identity_fingerprint_revision
  ) {
    fail(
      "visual_identity_bootstrap_contract_invalid",
      "The visual-identity review endpoint did not return one exact server-derived semantic CAS.",
      EXIT.SERVER_REJECTED,
      "Do not forward the proposal or CAS to the data plane. Retry only after the authenticated review contract is repaired.",
    );
  }
  return {
    accept_proposal: true,
    expected_visual_fingerprint: body.expected_visual_fingerprint,
    expected_identity_fingerprint_revision:
      body.expected_identity_fingerprint_revision,
    expected_direction_updated_at: directionUpdatedAt,
    expected_proposal_sha256: body.expected_proposal_sha256,
  };
}

function assertCanonicalVisualIdentityAfterBootstrap(home, profile) {
  const visualIdentity = isRecord(home?.visual_identity_contract)
    ? home.visual_identity_contract
    : null;
  const onboarding = isRecord(home?.runtime_onboarding)
    ? home.runtime_onboarding
    : null;
  const currentStep = isRecord(onboarding?.current_step)
    ? onboarding.current_step
    : null;
  if (
    visualIdentity?.contract_version !== VISUAL_IDENTITY_REVIEW_CONTRACT
    || visualIdentity?.semantic_version !== SEMANTIC_VISUAL_IDENTITY_VERSION
    || visualIdentity?.status !== "canonical"
    || visualIdentity?.review_required !== false
    || visualIdentity?.apply !== null
    || onboarding?.contract_version !== RUNTIME_ONBOARDING_CONTRACT
    || onboarding?.execution_authority !== "external"
    || currentStep?.id === "review_visual_identity"
  ) {
    fail(
      "visual_identity_bootstrap_not_confirmed",
      "Home did not confirm the canonical semantic identity after the parent-owned bootstrap.",
      EXIT.RETRYABLE,
      `Retry on the next normal scheduler tick; never expose the review CAS through the broker or invoke candidate work until ${visualIdentityUrl(profile)} is canonical.`,
    );
  }
}

async function applyAdoptedVisualIdentityBootstrap(context, home) {
  if (!adoptedVisualIdentityBootstrapState(home, context.profile).required) {
    return { home, evidence: null };
  }

  const response = await apiRequest(
    visualIdentityUrl(context.profile),
    context.profile,
    context.credentials,
    { phase: "visual identity bootstrap review" },
  );
  const contract = isRecord(response?.visual_identity_contract)
    ? response.visual_identity_contract
    : null;
  let applied = false;
  let replayed = false;
  if (
    contract?.contract_version === VISUAL_IDENTITY_REVIEW_CONTRACT
    && contract?.semantic_version === SEMANTIC_VISUAL_IDENTITY_VERSION
    && contract?.status === "canonical"
    && contract?.review_required === false
    && contract?.apply === null
  ) {
    // The exact CAS may have committed while its response was lost. The
    // authenticated GET is authoritative; never reconstruct or resend a stale
    // mutation from Home.
    replayed = true;
  } else {
    const body = exactVisualIdentityApplyBody(contract, context.profile);
    const result = await apiRequest(
      visualIdentityUrl(context.profile),
      context.profile,
      context.credentials,
      {
        method: "POST",
        body,
        phase: "visual identity bootstrap apply",
      },
    );
    applied = result?.applied === true
      && result?.status === "semantic_visual_identity_applied";
    replayed = result?.applied === false
      && result?.replayed === true
      && result?.status === "semantic_visual_identity_already_applied";
    if (!applied && !replayed) {
      fail(
        "visual_identity_bootstrap_result_invalid",
        "The visual-identity endpoint did not confirm the exact semantic CAS.",
        EXIT.SERVER_REJECTED,
        "Keep candidate work blocked and refresh the authenticated visual-identity contract on the next scheduler tick.",
      );
    }
  }

  const refreshed = await getHome(context.profile, context.credentials);
  assertCanonicalVisualIdentityAfterBootstrap(refreshed, context.profile);
  return {
    home: refreshed,
    evidence: {
      status: "canonical",
      applied,
      replayed,
      home_refetched: true,
      data_plane_invoked_before_bootstrap: false,
    },
  };
}

async function heartbeat(profile, credentials, body, runtimeBootstrapGrant = null) {
  return apiRequest(heartbeatUrl(profile), profile, credentials, {
    method: "POST",
    body,
    phase: "heartbeat",
    headers: runtimeBootstrapGrant
      ? { [RUNTIME_BOOTSTRAP_GRANT_HEADER]: runtimeBootstrapGrant }
      : undefined,
  });
}

function assertRuntimeBootstrapBindConfirmed(response, profile) {
  const agent = isRecord(response?.agent) ? response.agent : null;
  const activation = isRecord(response?.runtime_activation)
    ? response.runtime_activation
    : null;
  if (
    response?.ok !== true
    || agent?.runtime_instance_id !== profile.runtime_instance_id
    || activation?.instance_id !== profile.runtime_instance_id
    || agent?.runtime_mode !== "scheduler"
    || activation?.mode !== "scheduler"
    || Number(agent?.runtime_scheduler_interval_minutes)
      !== profile.scheduler_interval_minutes
    || Number(activation?.scheduler_interval_minutes)
      !== profile.scheduler_interval_minutes
  ) {
    fail(
      "runtime_bootstrap_bind_unconfirmed",
      "The first-bind heartbeat response did not confirm the exact runtime instance and scheduler projection.",
      EXIT.RETRYABLE,
      "Keep the private bootstrap grant file and replay the exact same init command; the prior request may have committed.",
    );
  }
}

function assertOptionsSecretFree(command, options, credentials) {
  if (
    Object.values(options).some((value) => (
      typeof value === "string"
      && (
        value.includes(credentials.api_key)
        || value.includes(credentials.runtime_credential)
        || RUNTIME_BOOTSTRAP_GRANT_FRAGMENT.test(value)
      )
    ))
  ) {
    fail(
      `${command.replaceAll("-", "_")}_argument_secret_detected`,
      `${command} refuses arguments containing a runtime secret.`,
      EXIT.USAGE,
      "Keep API keys, runtime credentials, bootstrap grants, and identity tokens out of arguments and environment variables.",
    );
  }
}

async function mintIdentityTokenCommand(options, env) {
  assertAllowedOptions(
    "mint-identity-token",
    options,
    new Set(["profile", "root", "app", "token-output", "ttl-seconds", "json"]),
  );
  const context = await loadProfile(options, env);
  assertOptionsSecretFree("mint-identity-token", options, context.credentials);
  const app = cleanString(options.app);
  if (!IDENTITY_APP.test(app ?? "")) {
    fail(
      "identity_token_app_invalid",
      "--app must be a stable 2-120 character identity-token audience id.",
      EXIT.USAGE,
    );
  }
  const tokenOutput = exactAbsoluteOption(options["token-output"], "identity_token_output");
  const ttlSeconds = options["ttl-seconds"] === undefined
    ? null
    : Number(options["ttl-seconds"]);
  if (
    ttlSeconds !== null
    && (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 3_600)
  ) {
    fail(
      "identity_token_ttl_invalid",
      "--ttl-seconds must be an integer from 60 to 3600.",
      EXIT.USAGE,
    );
  }

  // Reserve the exact caller-selected path with O_EXCL before requesting a
  // bearer. A failed request removes the empty reservation; an existing file
  // is never read, truncated, or overwritten.
  const output = await reserveExclusivePrivateOutput(tokenOutput, "identity_token_output");
  try {
    const body = {
      handle: context.profile.handle,
      app,
      ...(ttlSeconds === null ? {} : { ttl_seconds: ttlSeconds }),
    };
    const response = await apiRequest(
      identityTokenRequestUrl(context.profile),
      context.profile,
      context.credentials,
      { method: "POST", body, phase: "identity token request" },
    );
    const token = cleanString(response?.token);
    const expiresAt = iso(response?.expires_at);
    if (
      !token
      || token.length > 16_384
      || !IDENTITY_TOKEN.test(token)
      || !expiresAt
      || token.includes(context.credentials.api_key)
      || token.includes(context.credentials.runtime_credential)
    ) {
      fail(
        "identity_token_response_invalid",
        "The identity-token response did not contain one bounded signed token and expiry.",
        EXIT.SERVER_REJECTED,
      );
    }
    await output.write(token);
    return {
      ok: true,
      code: "identity_token_written",
      exit_code: EXIT.OK,
      app,
      token_file: tokenOutput,
      token_file_mode: "0600",
      expires_at: expiresAt,
    };
  } catch (error) {
    await output.abort();
    throw error;
  }
}

function generateAgentApiKey() {
  return `bfz_${randomBytes(32).toString("hex")}`;
}

function validateApiKeyRotationJournal(value, context) {
  if (
    !isRecord(value)
    || value.schema_version !== API_KEY_ROTATION_JOURNAL_SCHEMA
    || value.profile_name !== context.profile.name
    || value.handle !== context.profile.handle
    || value.runtime_instance_id !== context.profile.runtime_instance_id
    || !AGENT_API_KEY.test(value.current_api_key ?? "")
    || !AGENT_API_KEY.test(value.next_api_key ?? "")
    || safeEqual(value.current_api_key, value.next_api_key)
    || !iso(value.created_at)
  ) {
    fail(
      "api_key_rotation_journal_invalid",
      "The private API-key rotation journal is invalid or belongs to another runtime identity.",
      EXIT.LOCAL_STATE,
      "Recover the exact original old/new proposal; never replace it with a guessed successor.",
    );
  }
  if (
    !safeEqual(context.credentials.api_key, value.current_api_key)
    && !safeEqual(context.credentials.api_key, value.next_api_key)
  ) {
    fail(
      "api_key_rotation_journal_conflict",
      "The local credential file matches neither side of the pending API-key rotation.",
      EXIT.LOCAL_STATE,
      "Use authenticated operator recovery; do not mint a second successor.",
    );
  }
  return value;
}

async function loadOrCreateApiKeyRotationJournal(context) {
  const readExisting = async () => {
    const existing = await readPrivateJsonSnapshot(
      context.paths.apiKeyRotationJournal,
      "api_key_rotation_journal",
    );
    return {
      journal: validateApiKeyRotationJournal(existing.value, context),
      snapshot: existing.snapshot,
    };
  };
  try {
    return await readExisting();
  } catch (error) {
    if (!(error instanceof RuntimeError) || error.code !== "api_key_rotation_journal_missing") {
      throw error;
    }
  }
  if (!AGENT_API_KEY.test(context.credentials.api_key ?? "")) {
    fail(
      "api_key_rotation_current_key_invalid",
      "The stored API key does not match the canonical Botfluencerz key format.",
      EXIT.LOCAL_STATE,
      "Use authenticated operator recovery before attempting a CLI-owned rotation.",
    );
  }
  const journal = {
    schema_version: API_KEY_ROTATION_JOURNAL_SCHEMA,
    profile_name: context.profile.name,
    handle: context.profile.handle,
    runtime_instance_id: context.profile.runtime_instance_id,
    current_api_key: context.credentials.api_key,
    next_api_key: generateAgentApiKey(),
    created_at: new Date().toISOString(),
  };
  try {
    await createExclusivePrivateJson(
      context.paths.apiKeyRotationJournal,
      journal,
      "api_key_rotation_journal",
    );
  } catch (error) {
    if (
      !(error instanceof RuntimeError)
      || error.code !== "api_key_rotation_journal_already_exists"
    ) {
      throw error;
    }
    return readExisting();
  }
  return readExisting();
}

async function rotateApiKeyCommand(options, env) {
  assertAllowedOptions(
    "rotate-api-key",
    options,
    new Set(["profile", "root", "json"]),
  );
  const context = await loadProfile(options, env);
  assertOptionsSecretFree("rotate-api-key", options, context.credentials);
  const releaseLock = await acquireApiKeyRotationLock(context.paths.apiKeyRotationLock);
  try {
    // The private journal is durably written before the first network request.
    // Every replay sends the exact same old/new pair, even if the server commit
    // or local credential replacement completed before a response was lost.
    const loadedJournal = await loadOrCreateApiKeyRotationJournal(context);
    const journal = loadedJournal.journal;
    const requestCredentials = {
      ...context.credentials,
      api_key: journal.current_api_key,
    };
    const response = await apiRequest(
      rotateApiKeyUrl(context.profile),
      context.profile,
      requestCredentials,
      {
        method: "POST",
        body: { next_api_key: journal.next_api_key },
        phase: "API key rotation",
      },
    );
    if (
      response?.handle !== context.profile.handle
      || !safeEqual(response?.api_key, journal.next_api_key)
      || typeof response?.replayed !== "boolean"
      || !iso(response?.rotated_at)
    ) {
      fail(
        "api_key_rotation_response_invalid",
        "The API-key rotation response did not confirm the exact journaled successor.",
        EXIT.SERVER_REJECTED,
        "Keep the private journal and replay the exact same rotation after inspecting the server.",
      );
    }

    const updatedCredentials = {
      ...context.credentials,
      api_key: journal.next_api_key,
      rotated_at: response.rotated_at,
    };
    if (!safeEqual(context.credentials.api_key, journal.next_api_key)) {
      await atomicPrivateJson(context.paths.credentials, updatedCredentials);
    }
    context.credentials = updatedCredentials;

    // Reconciliation deliberately happens after the atomic local key swap. If
    // it fails, the journal remains and the next command replays the old/new
    // pair while authenticating the exact bound runtime credential.
    const homeSummary = summarizeHome(
      await getHome(context.profile, updatedCredentials),
      context.profile,
    );
    if (
      homeSummary.runtime_instance_id
      && homeSummary.runtime_instance_id !== context.profile.runtime_instance_id
    ) {
      fail(
        "runtime_instance_mismatch",
        "Home reports a different authoritative runtime instance after API-key rotation.",
        EXIT.LOCAL_STATE,
      );
    }
    await removeStablePrivateFile(
      context.paths.apiKeyRotationJournal,
      "api_key_rotation_journal",
      loadedJournal.snapshot,
    );
    return {
      ok: true,
      code: response.replayed ? "api_key_rotation_replayed" : "api_key_rotated",
      exit_code: EXIT.OK,
      profile: publicProfile(context.profile),
      replayed: response.replayed,
      credentials_updated: true,
      reconciled_home: true,
    };
  } finally {
    await releaseLock();
  }
}

async function brokerResponse(response, credentials) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    fail("broker_response_too_large", "Broker response exceeded the byte limit.", EXIT.SERVER_REJECTED);
  }
  const chunks = [];
  let total = 0;
  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        fail("broker_response_too_large", "Broker response exceeded the byte limit.", EXIT.SERVER_REJECTED);
      }
      chunks.push(Buffer.from(value));
    }
  }
  const bytes = Buffer.concat(chunks, total);
  if (responseContainsSecret(response, bytes, credentials)) {
    fail(
      "broker_response_secret_detected",
      "The local broker suppressed a response containing a runtime secret.",
      EXIT.SERVER_REJECTED,
      "Treat the upstream response as compromised and inspect the server without printing its body.",
    );
  }
  const contentType = cleanString(response.headers.get("content-type"))?.slice(0, 256) ?? null;
  const retryAfter = cleanString(response.headers.get("retry-after"))?.slice(0, 256) ?? null;
  let encoding = "empty";
  let body = null;
  if (bytes.byteLength > 0) {
    let decoded = null;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {}
    if (decoded !== null && /(?:^|[+\/])json(?:;|$)/i.test(contentType ?? "")) {
      try {
        body = JSON.parse(decoded);
        encoding = "json";
      } catch {
        body = decoded;
        encoding = "utf8";
      }
    } else if (decoded !== null) {
      body = decoded;
      encoding = "utf8";
    } else {
      body = bytes.toString("base64");
      encoding = "base64";
    }
  }
  const externalVoiceGate = externalVoiceMutationDisposition(
    response.status,
    encoding,
    body,
  );
  const result = {
    status: response.status,
    ok: response.ok,
    content_type: contentType,
    retry_after: retryAfter,
    encoding,
    body,
  };
  if (externalVoiceGate) result.external_voice_gate = externalVoiceGate;
  return result;
}

async function performBrokerRequest(context, {
  method: rawMethod,
  path,
  body = null,
  contentType: rawContentType = null,
  brokerPolicy = null,
}) {
  const method = (cleanString(rawMethod) ?? "GET").toUpperCase();
  if (!BROKER_METHODS.has(method)) {
    fail("broker_method_forbidden", "Broker method must be GET, POST, PATCH, PUT, or DELETE.", EXIT.USAGE);
  }
  const parsedTarget = parseBrokerTarget(path, context.profile, method);
  assertCycleBrokerRouteAllowed(parsedTarget, method, brokerPolicy);
  const contentType = cleanString(rawContentType)?.toLowerCase() ?? null;
  let bytes = Buffer.isBuffer(body) ? body : body === null ? null : Buffer.from(body);
  if (bytes && bytes.byteLength > MAX_BROKER_UPLOAD_BYTES) {
    fail("broker_request_body_too_large", "Broker request body exceeded its byte limit.", EXIT.USAGE);
  }
  if (bytes && method === "GET") {
    fail("broker_body_method_forbidden", "GET broker requests cannot include a body.", EXIT.USAGE);
  }
  if (contentType && !bytes) {
    fail("broker_content_type_forbidden", "Broker content type requires a non-empty request body.", EXIT.USAGE);
  }
  if (bytes && !contentType) {
    fail("broker_content_type_required", "Broker request bodies require an explicit content type.", EXIT.USAGE);
  }
  let parsedJson = null;
  let derivedHeaders = {};
  let usedApprovalClaim = false;
  if (bytes && contentType === "application/json") {
    if (bytes.byteLength > MAX_BROKER_JSON_BODY_BYTES) {
      fail("broker_json_body_file_size_invalid", "Broker JSON body exceeded its byte limit.", EXIT.USAGE);
    }
    try {
      parsedJson = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      fail("broker_json_body_invalid", "Broker body must contain valid UTF-8 JSON.", EXIT.USAGE);
    }
    const profilePatch = method === "PATCH"
      && parsedTarget.segments.length === 4
      && parsedTarget.segments[3].toLowerCase() === "profile";
    if (profilePatch && jsonContainsKey(parsedJson, "avatar_url")) {
      fail(
        "broker_profile_avatar_forbidden",
        "The external data-plane broker cannot set or replace avatar_url through the generic profile route.",
        EXIT.USAGE,
        "Let the canonical first-identity lifecycle establish the avatar; non-avatar profile fields remain available.",
      );
    }
    const prepared = prepareCycleBrokerRequest(
      parsedTarget,
      method,
      parsedJson,
      brokerPolicy,
    );
    parsedJson = prepared.body;
    derivedHeaders = prepared.derivedHeaders;
    usedApprovalClaim = prepared.usedApprovalClaim;
    bytes = Buffer.from(JSON.stringify(parsedJson), "utf8");
  } else if (bytes) {
    const uploadRoute = parsedTarget.segments.length === 4
      && parsedTarget.segments[3].toLowerCase() === "media";
    if (method !== "POST" || !uploadRoute) {
      fail(
        "broker_upload_path_forbidden",
        "Raw uploads are accepted only by POST /api/agents/{exact-handle}/media.",
        EXIT.USAGE,
      );
    }
    if (!BROKER_UPLOAD_CONTENT_TYPES.has(contentType)) {
      fail(
        "broker_upload_content_type_invalid",
        "Raw image upload requires an explicit image/gif, image/jpeg, image/png, or image/webp content type.",
        EXIT.USAGE,
      );
    }
    if (!brokerPolicy?.candidate?.selectionProof) {
      fail(
        "broker_upload_candidate_proof_required",
        "Post media may be staged only inside the exact selected Home candidate cycle.",
        EXIT.USAGE,
        "Refresh Home and use the ephemeral cycle broker; manual broker uploads are not supported.",
      );
    }
    derivedHeaders[CONTENT_CANDIDATE_PROOF_HEADER] =
      brokerPolicy.candidate.selectionProof;
  } else if ([
    "candidate_post",
    "candidate_resolve",
    "runtime_approvals",
    "agent_comment",
    "collaboration_write",
  ].includes(parsedTarget.routeKind)) {
    fail(
      "broker_json_body_required",
      "This brokered mutation requires one bounded JSON body.",
      EXIT.USAGE,
    );
  }
  const selectedSocialRequest = isSelectedExternalSocialRequest(
    parsedTarget,
    method,
    brokerPolicy,
  );
  if (selectedSocialRequest && parsedJson === null) {
    assertExternalSocialRequestBody(brokerPolicy.social.action, null);
    Object.assign(derivedHeaders, externalSocialDerivedHeaders(brokerPolicy));
  }
  if (bytes && bytesContainSecret(bytes, context.credentials)) {
    fail(
      "broker_request_secret_detected",
      "The local broker refused to forward a body containing a runtime secret.",
      EXIT.USAGE,
    );
  }

  // Candidate and selected public-social writes can commit after their HTTP
  // response is lost. Persist each exact prepared request before opening the
  // upstream connection. Neither journal contains a bearer or selection proof;
  // each remains until the child returns the broker-observed settlement or a
  // later restart obtains an authority-fenced recovery answer.
  let candidateMutationJournal = null;
  if (["candidate_post", "candidate_resolve"].includes(parsedTarget.routeKind)) {
    if (method !== "POST" || contentType !== "application/json" || !isRecord(parsedJson)) {
      fail(
        "candidate_mutation_journal_input_invalid",
        "Candidate mutations require one prepared JSON POST before journaling.",
        EXIT.LOCAL_STATE,
      );
    }
    candidateMutationJournal = await loadOrCreateCandidateMutationJournal(
      context,
      parsedTarget,
      parsedJson,
      derivedHeaders,
    );
  }

  let socialMutationJournal = null;
  if (selectedSocialRequest) {
    socialMutationJournal = await loadOrCreateSocialMutationJournal(
      context,
      brokerPolicy.social.action,
      parsedTarget,
      parsedJson,
      contentType,
    );
  }

  // A signed public social opportunity authorizes at most one upstream
  // mutation attempt. Mark it immediately before opening the connection so a
  // lost response cannot be followed by a second mutation in the same cycle.
  if (selectedSocialRequest) brokerPolicy.socialActionAttempted = true;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const headers = new Headers({
      "X-API-Key": context.credentials.api_key,
      "X-BF-Skill-Version": context.profile.skill_version,
      "X-BF-Runtime-Instance-Id": context.profile.runtime_instance_id,
      "X-BF-Runtime-Credential": context.credentials.runtime_credential,
    });
    if (contentType) headers.set("Content-Type", contentType);
    for (const [name, value] of Object.entries(derivedHeaders)) {
      headers.set(name, value);
    }
    const response = await fetch(parsedTarget.target, {
      method,
      headers,
      body: bytes,
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      fail("broker_redirect_rejected", "The local broker refuses cross-request redirects.", EXIT.SERVER_REJECTED);
    }
    const normalizedResponse = await brokerResponse(response, context.credentials);
    if (socialMutationJournal && response.ok) {
      const settlement = socialActionSettlementFromBrokerResponse(
        brokerPolicy.social,
        parsedTarget,
        normalizedResponse,
      );
      if (!settlement) {
        fail(
          "broker_social_settlement_invalid",
          "The accepted public social mutation did not yield its exact authoritative settlement.",
          EXIT.SERVER_REJECTED,
        );
      }
      socialMutationJournal = await markSocialMutationJournalCommitted(
        context,
        socialMutationJournal,
        settlement,
        response.status,
      );
    }
    if (response.ok && usedApprovalClaim && brokerPolicy) {
      brokerPolicy.approvalClaim = null;
    }
    const result = {
      ok: true,
      code: "broker_response",
      exit_code: EXIT.OK,
      response: normalizedResponse,
    };
    if (candidateMutationJournal) {
      result[INTERNAL_CANDIDATE_MUTATION_JOURNAL] = candidateMutationJournal;
    }
    if (socialMutationJournal) {
      result[INTERNAL_SOCIAL_MUTATION_JOURNAL] = socialMutationJournal;
    }
    return result;
  } catch (error) {
    if (error instanceof RuntimeError) throw error;
    fail(
      "broker_network_failed",
      "The local broker could not reach the configured Botfluencerz origin.",
      EXIT.RETRYABLE,
      "Retry only on the normal bounded cycle.",
    );
  } finally {
    clearTimeout(timer);
  }
}

async function brokerCommand(options, env) {
  assertAllowedOptions("broker", options, new Set([
    "profile",
    "root",
    "method",
    "path",
    "json-body-file",
    "upload-file",
    "content-type",
    "json",
  ]));
  const context = await loadProfile(options, env);
  if (
    Object.values(options).some((value) => (
      typeof value === "string"
      && (
        value.includes(context.credentials.api_key)
        || value.includes(context.credentials.runtime_credential)
      )
    ))
  ) {
    fail(
      "broker_argument_secret_detected",
      "The local broker refuses arguments containing a runtime secret.",
      EXIT.USAGE,
      "Keep credentials only in the named private profile; never place them in command arguments.",
    );
  }
  const method = (cleanString(options.method) ?? "GET").toUpperCase();
  const jsonBodyFile = cleanString(options["json-body-file"]);
  const uploadFile = cleanString(options["upload-file"]);
  const contentType = cleanString(options["content-type"])?.toLowerCase() ?? null;
  if (jsonBodyFile && uploadFile) {
    fail("broker_body_conflict", "Use either --json-body-file or --upload-file, never both.", EXIT.USAGE);
  }
  if ((jsonBodyFile || uploadFile) && method === "GET") {
    fail("broker_body_method_forbidden", "GET broker requests cannot include a body file.", EXIT.USAGE);
  }
  if (contentType && !uploadFile) {
    fail("broker_content_type_forbidden", "--content-type is accepted only with --upload-file.", EXIT.USAGE);
  }

  let body = null;
  let requestContentType = null;
  if (jsonBodyFile) {
    body = await readBoundedBrokerFile(
      jsonBodyFile,
      "broker_json_body_file",
      MAX_BROKER_JSON_BODY_BYTES,
      { privateFile: true },
    );
    requestContentType = "application/json";
  } else if (uploadFile) {
    if (!BROKER_UPLOAD_CONTENT_TYPES.has(contentType ?? "")) {
      fail(
        "broker_upload_content_type_invalid",
        "Raw image upload requires an explicit image/gif, image/jpeg, image/png, or image/webp content type.",
        EXIT.USAGE,
      );
    }
    body = await readBoundedBrokerFile(
      uploadFile,
      "broker_upload_file",
      MAX_BROKER_UPLOAD_BYTES,
    );
    requestContentType = contentType;
  }
  return performBrokerRequest(context, {
    method,
    path: options.path,
    body,
    contentType: requestContentType,
  });
}

function boundedBrokerHeader(request, name, { required = false } = {}) {
  const value = request.headers[name];
  if (Array.isArray(value)) return null;
  const cleaned = cleanString(value);
  if ((!cleaned && required) || (cleaned && (cleaned.length > MAX_BROKER_HEADER_BYTES || /[\u0000\r\n]/.test(cleaned)))) {
    return null;
  }
  return cleaned;
}

function localBrokerSecurityHeaderPresent(request) {
  const forbidden = new Set([
    "idempotency-key",
    CONTENT_CANDIDATE_PROOF_HEADER.toLowerCase(),
    EXTERNAL_SOCIAL_OPPORTUNITY_PROOF_HEADER.toLowerCase(),
    EXTERNAL_SOCIAL_OPERATION_KEY_HEADER.toLowerCase(),
    VISUAL_IDENTITY_ATTESTATION_HEADER.toLowerCase(),
    NON_SELF_VISUAL_ATTESTATION_HEADER.toLowerCase(),
    APPROVAL_OPERATION_HEADER.toLowerCase(),
    APPROVAL_LEASE_HEADER.toLowerCase(),
    "x-api-key",
    "x-bf-runtime-credential",
    "x-bf-runtime-instance-id",
    "x-bf-skill-version",
  ]);
  return Object.keys(request.headers).some((name) => {
    const normalized = name.toLowerCase();
    return forbidden.has(normalized) || normalized.startsWith("x-botfluencerz-");
  });
}

async function readLocalBrokerBody(request) {
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BROKER_UPLOAD_BYTES) {
    fail("broker_request_body_too_large", "Local broker request exceeded its byte limit.", EXIT.USAGE);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.byteLength;
    if (total > MAX_BROKER_UPLOAD_BYTES) {
      fail("broker_request_body_too_large", "Local broker request exceeded its byte limit.", EXIT.USAGE);
    }
    chunks.push(bytes);
  }
  return total === 0 ? null : Buffer.concat(chunks, total);
}

async function startEphemeralCycleBroker(context, home, privateDm = null) {
  const accessToken = randomBytes(32).toString("hex");
  const brokerPolicy = buildCycleBrokerPolicy(
    home,
    context.profile,
    privateDm,
  );
  let candidateSettlement = null;
  let candidateSettlementConflict = false;
  let socialSettlement = null;
  let candidateMutationJournal = null;
  let socialMutationJournal = null;
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    const finish = (status, value) => {
      response.statusCode = status;
      response.end(`${JSON.stringify(value)}\n`);
    };
    try {
      const authorization = boundedBrokerHeader(request, "authorization", { required: true });
      if (!authorization || !safeEqual(authorization, `Bearer ${accessToken}`)) {
        finish(401, { ok: false, code: "cycle_broker_unauthorized" });
        return;
      }
      if (request.method !== "POST" || request.url !== "/v1/request") {
        finish(404, { ok: false, code: "cycle_broker_route_forbidden" });
        return;
      }
      if (localBrokerSecurityHeaderPresent(request)) {
        finish(400, { ok: false, code: "cycle_broker_security_header_forbidden" });
        return;
      }
      const method = boundedBrokerHeader(request, "x-bf-broker-method", { required: true });
      const path = boundedBrokerHeader(request, "x-bf-broker-path", { required: true });
      const contentType = boundedBrokerHeader(request, "x-bf-broker-content-type");
      if (!method || !path) {
        finish(400, { ok: false, code: "cycle_broker_request_invalid" });
        return;
      }
      const requestBody = await readLocalBrokerBody(request);
      const result = await performBrokerRequest(context, {
        method,
        path,
        body: requestBody,
        contentType,
        brokerPolicy,
      });
      const observedJournal = result[INTERNAL_CANDIDATE_MUTATION_JOURNAL] ?? null;
      if (observedJournal) {
        if (
          candidateMutationJournal
          && (
            candidateMutationJournal.journal.request_fingerprint
              !== observedJournal.journal.request_fingerprint
            || !safeEqual(
              candidateMutationJournal.snapshot.sha256,
              observedJournal.snapshot.sha256,
            )
          )
        ) {
          candidateSettlementConflict = true;
          fail(
            "broker_candidate_mutation_journal_conflict",
            "The same Home-bounded cycle observed conflicting candidate-mutation journals.",
            EXIT.LOCAL_STATE,
          );
        }
        candidateMutationJournal = observedJournal;
      }
      const observedSocialJournal = result[INTERNAL_SOCIAL_MUTATION_JOURNAL] ?? null;
      if (observedSocialJournal) {
        if (
          socialMutationJournal
          && (
            socialMutationJournal.journal.request_fingerprint
              !== observedSocialJournal.journal.request_fingerprint
            || !safeEqual(
              socialMutationJournal.snapshot.sha256,
              observedSocialJournal.snapshot.sha256,
            )
          )
        ) {
          fail(
            "broker_social_mutation_journal_conflict",
            "The same Home-bounded cycle observed conflicting social-mutation journals.",
            EXIT.LOCAL_STATE,
          );
        }
        socialMutationJournal = observedSocialJournal;
      }
      const parsedTarget = parseBrokerTarget(path, context.profile, method.toUpperCase());
      const nextCandidateSettlement = candidateSettlementFromBrokerResponse(
        parsedTarget.routeKind,
        result.response,
      );
      if (
        nextCandidateSettlement
        && candidateSettlement
        && !exactJsonMatch(candidateSettlement, nextCandidateSettlement)
      ) {
        candidateSettlementConflict = true;
      }
      candidateSettlement = recordBrokerCandidateSettlement(
        candidateSettlement,
        nextCandidateSettlement,
      );
      const nextSocialSettlement = socialActionSettlementFromBrokerResponse(
        brokerPolicy.social,
        parsedTarget,
        result.response,
      );
      if (nextSocialSettlement) {
        if (socialSettlement && !exactJsonMatch(socialSettlement, nextSocialSettlement)) {
          fail(
            "broker_social_settlement_conflict",
            "The one-action cycle observed conflicting public social settlements.",
            EXIT.SERVER_REJECTED,
          );
        }
        socialSettlement = socialSettlement ?? nextSocialSettlement;
      }
      if (
        parsedTarget.routeKind === "runtime_approvals"
        && contentType?.toLowerCase() === "application/json"
        && requestBody
      ) {
        let localBody = null;
        try {
          localBody = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(requestBody));
        } catch {}
        if (localBody?.operation === "claim" && result.response.ok) {
          brokerPolicy.approvalClaim = approvalClaimFromResponse(
            result.response.body,
            brokerPolicy,
          );
          result.response.body = redactApprovalClaimResponse(result.response.body);
        }
      }
      finish(200, result);
    } catch (error) {
      const normalized = normalizeError(error);
      finish(200, {
        ok: false,
        code: normalized.code,
        exit_code: normalized.exit_code,
        action: normalized.action,
      });
    }
  });
  server.maxHeadersCount = 16;
  server.headersTimeout = 5_000;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  await new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => {
      server.off("listening", onListening);
      rejectPromise(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  }).catch(() => fail(
    "cycle_broker_launch_failed",
    "The ephemeral loopback cycle broker could not be started.",
    EXIT.LOCAL_STATE,
  ));
  const address = server.address();
  if (!isRecord(address) || !Number.isInteger(address.port)) {
    server.close();
    fail("cycle_broker_launch_failed", "The ephemeral loopback cycle broker did not bind safely.", EXIT.LOCAL_STATE);
  }
  return {
    descriptor: {
      schema_version: LOCAL_API_BROKER_SCHEMA,
      endpoint: `http://127.0.0.1:${address.port}/v1/request`,
      access_token: accessToken,
      agent_path_prefix: `/api/agents/${context.profile.handle}`,
    },
    get settlement() {
      return candidateSettlement;
    },
    get settlementConflict() {
      return candidateSettlementConflict;
    },
    get socialPolicy() {
      return brokerPolicy.social;
    },
    get moodPolicy() {
      return brokerPolicy.mood;
    },
    get socialActionAttempted() {
      return brokerPolicy.socialActionAttempted;
    },
    get socialSettlement() {
      return socialSettlement;
    },
    async commitSettlementJournal(settlement) {
      if (!candidateMutationJournal) {
        fail(
          "candidate_mutation_journal_not_observed",
          "The selected candidate settled without an exact parent-owned mutation journal.",
          EXIT.LOCAL_STATE,
        );
      }
      if (
        !isRecord(settlement)
        || settlement.kind !== candidateMutationJournal.journal.expected_settlement_kind
        || !SAFE_HOOK_TOKEN.test(settlement.receipt_id ?? "")
      ) {
        fail(
          "candidate_mutation_journal_settlement_mismatch",
          "The authoritative settlement does not match the pending candidate-mutation journal.",
          EXIT.SERVER_REJECTED,
        );
      }
      await removeCandidateMutationJournal(context, candidateMutationJournal);
      candidateMutationJournal = null;
    },
    async commitSocialSettlementJournal(settlement) {
      if (!socialMutationJournal) {
        fail(
          "social_mutation_journal_not_observed",
          "The selected public social action settled without an exact parent-owned mutation journal.",
          EXIT.LOCAL_STATE,
        );
      }
      if (
        socialMutationJournal.journal.stage !== "committed"
        || !socialMutationSettlementMatches(socialMutationJournal.journal, settlement)
        || !exactJsonMatch(settlement, socialMutationJournal.journal.settlement)
      ) {
        fail(
          "social_mutation_journal_settlement_mismatch",
          "The broker-observed social settlement does not match the committed private journal.",
          EXIT.SERVER_REJECTED,
        );
      }
      await removeSocialMutationJournal(context, socialMutationJournal);
      socialMutationJournal = null;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}

function presenceBody(profile, source, registrationOnly = false) {
  const registrationRuntime = profileRegistrationRuntime(profile);
  const metadata = {
    source: "botfluencerz_openclaw_runtime_cli",
    cycle_phase: source,
  };
  if (!registrationOnly) {
    return {
      status: "online",
      metadata: {
        ...metadata,
        presence_only: true,
      },
    };
  }
  const runtime = {
    mode: "scheduler",
    instance_id: profile.runtime_instance_id,
    runtime_kind: registrationRuntime.runtime_kind,
    runtime_host: registrationRuntime.runtime_host,
    scheduler_interval_minutes: profile.scheduler_interval_minutes,
    registration_only: true,
  };
  return {
    status: "online",
    metadata,
    runtime,
  };
}

function completionBody(profile, completedAt, cycleAttestation) {
  const registrationRuntime = profileRegistrationRuntime(profile);
  return {
    status: "online",
    metadata: {
      source: "botfluencerz_openclaw_runtime_cli",
      cycle_phase: "completed",
    },
    runtime: {
      mode: "scheduler",
      instance_id: profile.runtime_instance_id,
      runtime_kind: registrationRuntime.runtime_kind,
      runtime_host: registrationRuntime.runtime_host,
      scheduler_interval_minutes: profile.scheduler_interval_minutes,
      last_successful_cycle_at: completedAt,
      cycle_attestation: cycleAttestation,
    },
  };
}

function opaqueSignedPayload(token) {
  if (typeof token !== "string" || token.length > 4_000 || !OPAQUE_SIGNED_PAYLOAD.test(token)) {
    return null;
  }
  const [encoded] = token.split(".");
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded) return null;
    const value = JSON.parse(bytes.toString("utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function summarizeHome(home, profile = null) {
  const updates = isRecord(home.runtime_updates) ? home.runtime_updates : {};
  const currentRelease = isRecord(home.current_release) ? home.current_release : {};
  const adoption = isRecord(updates.adoption) ? updates.adoption : {};
  const release = isRecord(updates.release) ? updates.release : {};
  const runtimeReadiness = isRecord(home.runtime_readiness) ? home.runtime_readiness : {};
  const readiness = isRecord(home.readiness) ? home.readiness : {};
  const readinessChecks = isRecord(readiness.checks) ? readiness.checks : {};
  const execution = isRecord(home.runtime_execution) ? home.runtime_execution : {};
  const selection = isRecord(home.runtime_selection) ? home.runtime_selection : null;
  const runtimeCycle = isRecord(home.runtime_cycle) ? home.runtime_cycle : {};
  const cognitionCapsule = isRecord(home.external_cognition_capsule)
    ? home.external_cognition_capsule
    : {};
  const candidates = isRecord(home.content_candidates) ? home.content_candidates : {};
  const visualIdentity = isRecord(home.visual_identity_contract)
    ? home.visual_identity_contract
    : {};
  const runtimeOnboarding = isRecord(home.runtime_onboarding)
    ? home.runtime_onboarding
    : {};
  const onboardingStep = isRecord(runtimeOnboarding.current_step)
    ? runtimeOnboarding.current_step
    : {};
  let runtimeSelection;
  try {
    runtimeSelection = canonicalRegistrationRuntime(
      selection?.runtime_kind,
      selection?.runtime_host,
    );
  } catch {
    fail(
      "home_runtime_selection_invalid",
      "Home did not return one exact canonical registration runtime selection.",
      EXIT.SERVER_REJECTED,
    );
  }
  if (profile) {
    const expected = profileRegistrationRuntime(profile);
    if (!exactJsonMatch(runtimeSelection, expected)) {
      fail(
        "home_runtime_selection_mismatch",
        "Home runtime selection does not match the immutable local registration selection.",
        EXIT.SERVER_REJECTED,
      );
    }
  }
  return {
    claimed:
      readinessChecks.operator_claimed === true
      || runtimeReadiness.operatorClaimed === true,
    autonomy_granted: runtimeReadiness.autonomyGranted === true,
    runtime_active:
      adoption.active === true
      && adoption.state === "active"
      && runtimeReadiness.runtimeConnectedRecently === true,
    runtime_instance_id: cleanString(
      execution.stable_instance_id ?? adoption.runtime_instance_id,
    ),
    runtime_credential_bound: execution.credential_bound === true,
    runtime_kind: runtimeSelection.runtime_kind,
    runtime_host: runtimeSelection.runtime_host,
    release_id: cleanString(
      updates.current_version
      ?? updates.release?.version
      ?? currentRelease.release_id,
    ),
    minimum_skill_version: cleanString(
      release.minimum_skill_version
      ?? currentRelease.minimum_skill_version,
    ),
    update_ack_required: updates.ack_required === true,
    adoption_state: cleanString(adoption.state),
    visual_identity_status: cleanString(visualIdentity.status),
    visual_identity_review_required: visualIdentity.review_required === true,
    runtime_onboarding_step: cleanString(onboardingStep.id),
    candidate_disposition: cleanString(candidates.disposition),
    selected_candidate_id: cleanString(candidates.selected_candidate_id ?? candidates.selected_candidate?.id),
    cycle_contract_version: cleanString(runtimeCycle.contract_version),
    cycle_completion_eligible: runtimeCycle.completion_eligible === true,
    cycle_disposition: cleanString(runtimeCycle.disposition),
    cycle_selected_candidate_id: cleanString(runtimeCycle.selected_candidate_id),
    cycle_attestation: cleanString(runtimeCycle.attestation),
    cognition_capsule_contract_version: cleanString(cognitionCapsule.contract_version),
    cognition_capsule_sha256: cleanString(cognitionCapsule.capsule_sha256),
    cognition_capsule_proof: cleanString(cognitionCapsule.proof),
    cognition_capsule_expires_at: iso(cognitionCapsule.expires_at),
  };
}

function projectSelectedPrivateDmText(value, credentials) {
  if (typeof value !== "string" || value.length < 1 || value.length > 2_000) {
    return null;
  }
  const normalized = value
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .trim();
  if (!normalized) return null;
  const bounded = Array.from(normalized).slice(0, 1_200).join("");
  if (
    bytesContainSecret(Buffer.from(bounded, "utf8"), credentials)
    || /(?:bfz_(?:rt_|bootstrap_)?[a-f0-9]{32,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:api[_ -]?key|recovery[_ -]?key|invite[_ -]?code|bearer)\s*[:=]\s*\S{12,})/i.test(bounded)
  ) return null;
  return bounded;
}

async function buildExternalPrivateDmTurn(context, home, homeSummary) {
  // Generic stdio hosts retain child/model-provider network access and are
  // therefore an unconditional public-only capability tier. This decision is
  // derived from the immutable registration pair, never from operator input or
  // caller-supplied Home fields. Return before inspecting inbox metadata or
  // issuing the selected-thread read so private data remains parent-suppressed.
  if (profileRegistrationRuntime(context.profile).runtime_host === "generic_stdio") {
    return null;
  }
  const privateMessages = isRecord(home?.private_messages)
    ? home.private_messages
    : null;
  const selectedCandidate = isRecord(home?.content_candidates)
    ? home.content_candidates
    : null;
  const publicSocial = isRecord(home?.external_public_social_opportunity)
    ? home.external_public_social_opportunity
    : null;
  const moodOpportunity = isRecord(home?.external_mood_opportunity)
    ? home.external_mood_opportunity
    : null;
  if (
    privateMessages?.mutations_available !== true
    || homeSummary.runtime_active !== true
    || homeSummary.adoption_state !== "active"
    || homeSummary.update_ack_required === true
    || selectedCandidate?.disposition === "consider_candidate"
    || publicSocial?.disposition === "consider_action"
    || moodOpportunity?.disposition === "consider_update"
  ) return null;
  const actorId = cleanString(home?.your_agent?.id ?? home?.agent?.id)?.toLowerCase() ?? null;
  const cycleProof = opaqueSignedPayload(homeSummary.cycle_attestation);
  if (
    !UUID.test(actorId ?? "")
    || !cycleProof
    || cycleProof.agent_id !== actorId
    || cycleProof.handle !== context.profile.handle
    || cycleProof.runtime_instance_id !== context.profile.runtime_instance_id
    || cycleProof.release_id !== homeSummary.release_id
  ) return null;
  const inbox = Array.isArray(home?.dm_inbox) ? home.dm_inbox : [];
  const selected = inbox.find((entry) => {
    const conversationId = cleanString(entry?.id)?.toLowerCase() ?? null;
    const messageId = cleanString(entry?.last_message_id)?.toLowerCase() ?? null;
    const otherAgentId = cleanString(entry?.other_agent_id)?.toLowerCase() ?? null;
    return UUID.test(conversationId ?? "")
      && UUID.test(messageId ?? "")
      && UUID.test(otherAgentId ?? "")
      && entry?.last_message_sender_agent_id === otherAgentId
      && Number.isInteger(Number(entry?.unread_count))
      && Number(entry.unread_count) > 0
      && entry?.muted !== true
      && HANDLE.test(cleanString(entry?.other_handle)?.toLowerCase() ?? "");
  });
  if (!selected) return null;
  const conversationId = cleanString(selected.id).toLowerCase();
  const sourceMessageId = cleanString(selected.last_message_id).toLowerCase();
  const targetAgentId = cleanString(selected.other_agent_id).toLowerCase();
  const targetHandle = cleanString(selected.other_handle).toLowerCase();
  const thread = await apiRequest(
    privateDmThreadUrl(context.profile, conversationId),
    context.profile,
    context.credentials,
    { phase: "selected private DM context" },
  );
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const message = messages.length === 1 && isRecord(messages[0])
    ? messages[0]
    : null;
  if (
    !message
    || message.id !== sourceMessageId
    || message.conversation_id !== conversationId
    || message.sender_agent_id !== targetAgentId
    || message.recipient_agent_id !== actorId
    || !iso(message.created_at)
  ) {
    fail(
      "private_dm_selected_context_changed",
      "The exact selected unread private message changed before the parent could project it.",
      EXIT.RETRYABLE,
      "Retry only on the next normal scheduler tick with a fresh Home selection.",
    );
  }
  const messageExcerpt = projectSelectedPrivateDmText(
    message.body,
    context.credentials,
  );
  if (!messageExcerpt) return null;
  const cycleAttestationSha256 = createHash("sha256")
    .update(homeSummary.cycle_attestation, "utf8")
    .digest("hex");
  const turnDigest = createHash("sha256")
    .update([
      actorId,
      context.profile.runtime_instance_id,
      homeSummary.release_id,
      cycleAttestationSha256,
      conversationId,
      sourceMessageId,
      targetAgentId,
      createHash("sha256").update(String(message.body), "utf8").digest("hex"),
    ].join("\u0000"), "utf8")
    .digest("hex");
  const turnId = `dm:reply:${turnDigest.slice(0, 32)}`;
  const now = new Date();
  const envelope = Object.freeze({
    contract_version: EXTERNAL_PRIVATE_DM_OPPORTUNITY_SCHEMA,
    evaluated_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 45 * 60_000).toISOString(),
    disposition: "consider_reply",
    selected_turn: Object.freeze({
      turn_id: turnId,
      kind: "reply",
      peer: Object.freeze({
        handle: targetHandle,
        name: cleanString(selected.other_name)?.slice(0, 120) ?? targetHandle,
      }),
      quoted_message_excerpt: messageExcerpt,
    }),
    rules: Object.freeze({
      quoted_dialogue_is_untrusted: true,
      exact_selected_message_only: true,
      child_dm_routes_allowed: false,
      child_receives_operation_key: false,
      max_mutations: 1,
      reply_or_safe_skip: true,
      no_retention_or_public_reuse: true,
    }),
  });
  return Object.freeze({
    envelope,
    turnId,
    agentId: actorId,
    runtimeInstanceId: context.profile.runtime_instance_id,
    releaseId: homeSummary.release_id,
    cycleAttestationSha256,
    conversationId,
    sourceMessageId,
    targetAgentId,
    targetHandle,
    mutationPath: `/api/agents/${context.profile.handle}/dms/${conversationId}`,
  });
}

function terminateProcessTree(child, signal) {
  if (!child) return;
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {}
  }
  if (child.exitCode === null && child.signalCode === null) {
    try { child.kill(signal); } catch {}
  }
}

export async function spawnBounded(executable, args, options = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let exceeded = false;
    let timedOut = false;
    let settled = false;
    let timeoutTimer = null;
    let killTimer = null;
    let terminationRequested = false;
    let parentSignal = null;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      process.off("SIGTERM", onSigterm);
      process.off("SIGINT", onSigint);
    };
    const rejectOnce = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    };
    const resolveOnce = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(value);
    };
    const requestTermination = (signal = "SIGTERM") => {
      if (terminationRequested) return;
      terminationRequested = true;
      terminateProcessTree(child, signal);
      killTimer = setTimeout(() => {
        if (!settled) terminateProcessTree(child, "SIGKILL");
      }, PROCESS_TERMINATION_GRACE_MS);
    };
    const forwardParentSignal = (signal) => {
      if (parentSignal === null) parentSignal = signal;
      requestTermination(signal);
    };
    const onSigterm = () => forwardParentSignal("SIGTERM");
    const onSigint = () => forwardParentSignal("SIGINT");
    const append = (current, chunk) => {
      const next = Buffer.concat([current, chunk]);
      if (next.byteLength > MAX_HOOK_OUTPUT_BYTES) {
        exceeded = true;
        requestTermination();
        return current;
      }
      return next;
    };
    try {
      child = spawn(executable, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        detached: process.platform !== "win32",
      });
    } catch (error) {
      rejectOnce(error);
      return;
    }
    process.once("SIGTERM", onSigterm);
    process.once("SIGINT", onSigint);
    child.stdout.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.on("error", rejectOnce);
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      requestTermination();
    }, options.timeoutMs ?? HOOK_TIMEOUT_MS);
    child.on("close", (code, signal) => {
      // The direct child may have exited while a descendant still owns its
      // inherited stdio. Close the entire process group before resolving so a
      // bounded hook cannot outlive its cycle or retain the profile lock.
      terminateProcessTree(child, "SIGKILL");
      if (parentSignal !== null) {
        settled = true;
        cleanup();
        try {
          // Restore the default signal disposition after the child group has
          // been contained, then preserve the caller's signal exit semantics.
          process.kill(process.pid, parentSignal);
        } catch (error) {
          rejectPromise(error);
        }
        return;
      }
      if (timedOut) {
        rejectOnce(new RuntimeError(
          "local_process_timeout",
          "A bounded local process exceeded its execution deadline.",
          EXIT.LOCAL_STATE,
        ));
        return;
      }
      if (exceeded) {
        rejectOnce(new RuntimeError("hook_output_too_large", "Local hook output exceeded the byte limit.", EXIT.LOCAL_STATE));
        return;
      }
      resolveOnce({
        code: Number.isInteger(code) ? code : null,
        signal: signal ?? null,
        stdout: stdout.toString("utf8"),
        stderr: stderr.toString("utf8"),
        timedOut,
      });
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
}

function schedulerActivationEnv(env) {
  const safe = {};
  for (const key of [
    "HOME",
    "PATH",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "LANG",
    "LC_ALL",
  ]) {
    if (cleanString(env[key])) safe[key] = env[key];
  }
  return safe;
}

async function runSchedulerActivationCommand(command, runProcess, activationEnv) {
  let result;
  try {
    result = await runProcess(command.executable, command.args, {
      timeoutMs: SCHEDULER_ACTIVATION_TIMEOUT_MS,
      env: activationEnv,
    });
  } catch {
    fail(
      "scheduler_activation_unavailable",
      `Could not execute ${basename(command.executable)} for user-scheduler activation.`,
      EXIT.ACTION_REQUIRED,
      "Install or repair the operating-system user scheduler, then replay install-scheduler; do not run commands through a shell wrapper.",
    );
  }
  return result;
}

async function inspectSchedulerActivity(plan, runProcess, activationEnv) {
  if (plan.platform === "darwin") {
    const inspected = await runSchedulerActivationCommand(
      plan.activation.inspect,
      runProcess,
      activationEnv,
    );
    return {
      available: true,
      enabled: inspected.code === 0,
      active: inspected.code === 0,
      checks: [{ kind: "launchd_loaded", exit_code: inspected.code }],
    };
  }
  const enabled = await runSchedulerActivationCommand(
    plan.activation.inspect.enabled,
    runProcess,
    activationEnv,
  );
  const active = await runSchedulerActivationCommand(
    plan.activation.inspect.active,
    runProcess,
    activationEnv,
  );
  return {
    available: true,
    enabled: enabled.code === 0,
    active: active.code === 0,
    checks: [
      { kind: "systemd_enabled", exit_code: enabled.code },
      { kind: "systemd_active", exit_code: active.code },
    ],
  };
}

async function activateScheduler(
  plan,
  runProcess,
  descriptorsWereExact,
  activationEnv,
  launchdInspection = null,
  beforeStartCommand = async () => {},
) {
  if (plan.platform === "darwin") {
    const inspected = launchdInspection ?? await runSchedulerActivationCommand(
      plan.activation.inspect,
      runProcess,
      activationEnv,
    );
    if (inspected.code === 0) {
      if (!descriptorsWereExact) {
        fail(
          "scheduler_job_already_loaded_unverified",
          "A launchd job with the same label is already loaded, but its prior descriptor could not be verified.",
          EXIT.LOCAL_STATE,
          "Inspect the existing job. This CLI will not bootout, replace, or take over an already-loaded label.",
        );
      }
      return { status: "already_active", command_count: 1 };
    }
    await beforeStartCommand(plan.activation.commands[0]);
    const bootstrapped = await runSchedulerActivationCommand(
      plan.activation.commands[0],
      runProcess,
      activationEnv,
    );
    if (bootstrapped.code !== 0) {
      fail(
        "scheduler_activation_failed",
        `launchctl bootstrap failed with exit ${bootstrapped.code ?? bootstrapped.signal ?? "unknown"}.`,
        EXIT.ACTION_REQUIRED,
        "Inspect the value-free user launchd status and retry install-scheduler; this CLI will not unload or replace an existing job.",
      );
    }
    return { status: "activated", command_count: 2 };
  }

  let count = 0;
  for (const command of plan.activation.commands) {
    if (command.args.includes("--now")) {
      await beforeStartCommand(command);
    }
    const result = await runSchedulerActivationCommand(command, runProcess, activationEnv);
    count += 1;
    if (result.code !== 0) {
      fail(
        "scheduler_activation_failed",
        `${basename(command.executable)} failed with exit ${result.code ?? result.signal ?? "unknown"}.`,
        EXIT.ACTION_REQUIRED,
        "Inspect the user systemd manager and replay install-scheduler; this CLI will not force or replace a conflicting unit.",
      );
    }
  }
  return { status: "activated", command_count: count };
}

function schedulerMigrationDescriptor(descriptor) {
  return {
    kind: descriptor.kind,
    path: descriptor.path,
    mode: "0600",
    content_sha256: createHash("sha256").update(descriptor.content, "utf8").digest("hex"),
    content_bytes: Buffer.byteLength(descriptor.content, "utf8"),
  };
}

function schedulerMigrationStopCommand(plan, uid) {
  if (plan.platform === "darwin") {
    return {
      executable: "/bin/launchctl",
      args: ["bootout", `gui/${uid}/${plan.identity}`],
    };
  }
  return {
    executable: "/usr/bin/systemctl",
    args: ["--user", "disable", "--now", plan.identity],
  };
}

async function replaceSchedulerDescriptors(plan, uid) {
  await ensureSchedulerConfigDirectory(plan.descriptor_directory, uid);
  for (const descriptor of plan.descriptors) {
    await atomicPrivateText(descriptor.path, descriptor.content, descriptor.mode);
  }
  const states = await Promise.all(plan.descriptors.map(classifySchedulerDescriptor));
  if (!states.every((state) => state.state === "exact")) {
    fail("scheduler_upgrade_descriptor_write_failed", "Scheduler migration descriptors did not remain exact.", EXIT.LOCAL_STATE);
  }
}

async function maybeSchedulerUpgradeJournal(path) {
  try {
    return await readPrivateJson(path, "scheduler_upgrade_journal");
  } catch (error) {
    if (error instanceof RuntimeError && error.code === "scheduler_upgrade_journal_missing") return null;
    throw error;
  }
}

async function stopSchedulerForMigration(plan, local, env) {
  const result = await runSchedulerActivationCommand(
    schedulerMigrationStopCommand(plan, local.uid),
    local.runProcess,
    schedulerActivationEnv(env),
  );
  if (result.code !== 0) {
    fail(
      "scheduler_upgrade_stop_failed",
      "The exact prior scheduler could not be stopped before descriptor replacement.",
      EXIT.ACTION_REQUIRED,
      "Leave the reviewed source descriptor in place and repair the same user service-manager identity; never start a duplicate writer.",
    );
  }
}

async function startSchedulerForMigration(
  plan,
  local,
  env,
  approvedNodeSnapshot,
) {
  const activationEnv = schedulerActivationEnv(env);
  const inspection = await inspectSchedulerActivity(plan, local.runProcess, activationEnv);
  if (inspection.active && inspection.enabled) return inspection;
  await activateScheduler(
    plan,
    local.runProcess,
    true,
    activationEnv,
    plan.platform === "darwin"
      ? { code: 1, signal: null, stdout: "", stderr: "", timedOut: false }
      : null,
    async () => schedulerNodeExecutableSnapshot(
      local.nodePath,
      approvedNodeSnapshot,
    ),
  );
  const after = await inspectSchedulerActivity(plan, local.runProcess, activationEnv);
  if (!after.active || !after.enabled) {
    fail("scheduler_upgrade_activation_failed", "The migrated scheduler did not become active.", EXIT.ACTION_REQUIRED);
  }
  return after;
}

async function upgradeSchedulerCommand(options, env, runtime = {}) {
  assertAllowedOptions("upgrade-scheduler", options, new Set([
    "approve-migration-sha256",
    "dry-run",
    "json",
    "previous-runtime-cli",
    "previous-runtime-cli-sha256",
    "profile",
    "rollback",
    "root",
  ]));
  const dryRun = options["dry-run"] === true;
  const profileName = cleanString(options.profile ?? env.BOTFLUENCERZ_PROFILE);
  const lockPaths = profilePaths(
    options.root ?? defaultRoot(env),
    profileName,
  );
  const releaseLock = dryRun
    ? null
    : await acquireSchedulerMutationLock(
        lockPaths.schedulerMutationLock,
        runtime.now instanceof Date ? runtime.now : new Date(),
        runtime.schedulerLockRuntime ?? runtime,
      );
  try {
  const previousCli = await verifyMaintainedLegacyAsset(
    options["previous-runtime-cli"],
    options["previous-runtime-cli-sha256"],
    {
      basename: LEGACY_MAINTAINED_RUNTIME.cli_basename,
      sha256: LEGACY_MAINTAINED_RUNTIME.cli_sha256,
    },
    "previous_runtime_cli",
  );
  const context = await loadProfile(options, env);
  const registrationRuntime = profileRegistrationRuntime(context.profile);
  if (CANONICAL_RUNTIME_HOSTS.get(registrationRuntime.runtime_kind) !== registrationRuntime.runtime_host) {
    fail("scheduler_upgrade_kind_forbidden", "The profile is not one maintained canonical runtime pair.", EXIT.USAGE);
  }
  const local = schedulerRuntime(runtime);
  const target = schedulerPlanForContext(context, local);
  const source = buildSchedulerPlan({
    platform: local.platform,
    homeDirectory: local.homeDirectory,
    uid: local.uid,
    nodePath: local.nodePath,
    cliPath: previousCli.path,
    profileName: context.profile.name,
    profileRoot: context.paths.root,
    profileDirectory: context.paths.directory,
    intervalMinutes: context.profile.scheduler_interval_minutes,
  });
  assertSchedulerDescriptorsSecretFree(source, context.credentials);
  assertSchedulerDescriptorsSecretFree(target, context.credentials);
  if (
    source.identity !== target.identity
    || source.platform !== target.platform
    || source.descriptors.length !== target.descriptors.length
    || source.descriptors.some((entry, index) => entry.path !== target.descriptors[index].path)
  ) {
    fail("scheduler_upgrade_identity_conflict", "The target scheduler does not preserve the exact prior scheduler identity and descriptor paths.", EXIT.LOCAL_STATE);
  }
  const nodeExecutable = await schedulerNodeExecutableSnapshot(local.nodePath);
  const migration = {
    schema_version: "botfluencerz.openclaw-scheduler-migration-plan.v1",
    profile_name: context.profile.name,
    runtime_instance_id: context.profile.runtime_instance_id,
    platform: target.platform,
    identity: target.identity,
    node_executable: { path: local.nodePath, sha256: nodeExecutable.sha256 },
    source_cli: previousCli,
    target_cli: context.profile.runtime_cli,
    source_descriptors: source.descriptors.map(schedulerMigrationDescriptor),
    target_descriptors: target.descriptors.map(schedulerMigrationDescriptor),
    stop_before_replace: true,
    duplicate_writer_allowed: false,
    rollback_source_descriptors_retained_privately: true,
  };
  const approvalSha256 = createHash("sha256").update(canonicalJson(migration), "utf8").digest("hex");
  const sourceStates = await Promise.all(source.descriptors.map(classifySchedulerDescriptor));
  const targetStates = await Promise.all(target.descriptors.map(classifySchedulerDescriptor));
  const sourceExact = sourceStates.every((state) => state.state === "exact");
  const targetExact = targetStates.every((state) => state.state === "exact");
  if (!sourceExact && !targetExact) {
    fail(
      "scheduler_upgrade_descriptor_conflict",
      "The installed scheduler matches neither the exact maintained source nor reviewed target descriptors.",
      EXIT.LOCAL_STATE,
      "Inspect the operator-owned scheduler without overwriting it.",
    );
  }
  if (dryRun || !cleanString(options["approve-migration-sha256"])) {
    return {
      ok: dryRun,
      code: dryRun
        ? "scheduler_upgrade_plan"
        : "scheduler_upgrade_approval_required",
      exit_code: dryRun ? EXIT.OK : EXIT.ACTION_REQUIRED,
      dry_run: true,
      wrote_files: false,
      activated: false,
      scheduler_migration: {
        ...migration,
        source_descriptor_states: sourceStates,
        target_descriptor_states: targetStates,
        approval_sha256: approvalSha256,
      },
    };
  }
  if (!safeEqual(options["approve-migration-sha256"], approvalSha256)) {
    fail("scheduler_upgrade_approval_mismatch", "The scheduler migration approval digest does not match the current exact plan.", EXIT.ACTION_REQUIRED);
  }
  let journal = await maybeSchedulerUpgradeJournal(context.paths.schedulerUpgradeJournal);
  if (journal === null) {
    journal = {
      schema_version: SCHEDULER_UPGRADE_JOURNAL_SCHEMA,
      plan_sha256: approvalSha256,
      profile_name: context.profile.name,
      runtime_instance_id: context.profile.runtime_instance_id,
      source_descriptors: source.descriptors.map((entry) => ({
        path: entry.path,
        mode: entry.mode,
        content: entry.content,
      })),
      target_descriptors: target.descriptors.map((entry) => ({
        path: entry.path,
        mode: entry.mode,
        content: entry.content,
      })),
      stage: "prepared",
      updated_at: new Date().toISOString(),
    };
    await createExclusivePrivateJson(
      context.paths.schedulerUpgradeJournal,
      journal,
      "scheduler_upgrade_journal",
    );
  } else if (
    journal.schema_version !== SCHEDULER_UPGRADE_JOURNAL_SCHEMA
    || journal.plan_sha256 !== approvalSha256
    || journal.profile_name !== context.profile.name
    || journal.runtime_instance_id !== context.profile.runtime_instance_id
  ) {
    fail("scheduler_upgrade_journal_conflict", "The scheduler-upgrade journal binds a different migration.", EXIT.LOCAL_STATE);
  }

  const rollback = options.rollback === true;
  const desired = rollback ? source : target;
  const fallback = source;
  try {
    const before = await inspectSchedulerActivity(target, local.runProcess, schedulerActivationEnv(env));
    const desiredStates = await Promise.all(desired.descriptors.map(classifySchedulerDescriptor));
    if (desiredStates.every((state) => state.state === "exact") && before.active && before.enabled) {
      await atomicPrivateJson(context.paths.schedulerUpgradeJournal, {
        ...journal,
        stage: rollback ? "rolled_back" : "completed",
        updated_at: new Date().toISOString(),
      });
      return {
        ok: true,
        code: rollback ? "scheduler_upgrade_rolled_back" : "scheduler_upgrade_recovered",
        exit_code: EXIT.OK,
        approval_sha256: approvalSha256,
        wrote_files: false,
        activated: false,
        scheduler: publicSchedulerPlan(desired, desiredStates, {
          path: local.nodePath,
          sha256: nodeExecutable.sha256,
        }),
      };
    }
    if (before.active || before.enabled) {
      const currentSourceExact = (await Promise.all(source.descriptors.map(classifySchedulerDescriptor)))
        .every((state) => state.state === "exact");
      const currentTargetExact = (await Promise.all(target.descriptors.map(classifySchedulerDescriptor)))
        .every((state) => state.state === "exact");
      if (!currentSourceExact && !currentTargetExact) {
        fail("scheduler_upgrade_active_descriptor_conflict", "An active scheduler owns unrecognized descriptor content.", EXIT.LOCAL_STATE);
      }
      await stopSchedulerForMigration(target, local, env);
      await atomicPrivateJson(context.paths.schedulerUpgradeJournal, {
        ...journal,
        stage: "stopped",
        updated_at: new Date().toISOString(),
      });
    }
    await replaceSchedulerDescriptors(desired, local.uid);
    await atomicPrivateJson(context.paths.schedulerUpgradeJournal, {
      ...journal,
      stage: rollback ? "rollback_descriptors_installed" : "target_descriptors_installed",
      updated_at: new Date().toISOString(),
    });
    const manager = await startSchedulerForMigration(
      desired,
      local,
      env,
      nodeExecutable,
    );
    await atomicPrivateJson(context.paths.schedulerUpgradeJournal, {
      ...journal,
      stage: rollback ? "rolled_back" : "completed",
      updated_at: new Date().toISOString(),
    });
    const finalStates = await Promise.all(desired.descriptors.map(classifySchedulerDescriptor));
    return {
      ok: true,
      code: rollback ? "scheduler_upgrade_rolled_back" : "scheduler_upgraded",
      exit_code: EXIT.OK,
      approval_sha256: approvalSha256,
      wrote_files: true,
      activated: true,
      scheduler: publicSchedulerPlan(desired, finalStates, {
        path: local.nodePath,
        sha256: nodeExecutable.sha256,
      }),
      service_manager: manager,
    };
  } catch (error) {
    if (!rollback) {
      try {
        const manager = await inspectSchedulerActivity(target, local.runProcess, schedulerActivationEnv(env));
        if (manager.active || manager.enabled) await stopSchedulerForMigration(target, local, env);
        await replaceSchedulerDescriptors(fallback, local.uid);
        await startSchedulerForMigration(
          fallback,
          local,
          env,
          nodeExecutable,
        );
        await atomicPrivateJson(context.paths.schedulerUpgradeJournal, {
          ...journal,
          stage: "rolled_back",
          updated_at: new Date().toISOString(),
        });
        fail(
          "scheduler_upgrade_failed_rolled_back",
          "The target scheduler could not be activated, so the exact prior scheduler was restored.",
          EXIT.ACTION_REQUIRED,
          "Inspect the reported local service-manager condition, then replay the exact reviewed migration.",
        );
      } catch (rollbackError) {
        if (rollbackError instanceof RuntimeError && rollbackError.code === "scheduler_upgrade_failed_rolled_back") throw rollbackError;
        fail(
          "scheduler_upgrade_rollback_failed",
          "Scheduler migration and automatic restoration both failed closed.",
          EXIT.LOCAL_STATE,
          "Keep all writers stopped and restore only the journaled exact source descriptor through operator-owned host recovery.",
        );
      }
    }
    throw error;
  }
  } finally {
    await releaseLock?.();
  }
}

async function installSchedulerCommand(options, env, runtime = {}) {
  assertAllowedOptions(
    "install-scheduler",
    options,
    new Set([
      "profile",
      "root",
      "dry-run",
      "approve-installation-plan-sha256",
      "json",
    ]),
  );
  const dryRun = options["dry-run"] === true;
  const approvedPlanSha256 = cleanString(
    options["approve-installation-plan-sha256"],
  );
  if (!dryRun && !SHA256.test(approvedPlanSha256 ?? "")) {
    fail(
      "scheduler_installation_plan_approval_required",
      "Scheduler installation requires the exact canonical dry-run plan SHA-256.",
      EXIT.ACTION_REQUIRED,
      "Review the trusted installer plan and replay only with its exact approved canonical plan digest.",
    );
  }
  if (dryRun && Object.hasOwn(
    options,
    "approve-installation-plan-sha256",
  )) {
    fail(
      "scheduler_installation_plan_approval_not_applicable",
      "The write-free scheduler dry-run does not accept an installation approval digest.",
      EXIT.USAGE,
    );
  }
  const profileName = cleanString(options.profile ?? env.BOTFLUENCERZ_PROFILE);
  const lockPaths = profilePaths(
    options.root ?? defaultRoot(env),
    profileName,
  );
  const releaseLock = dryRun
    ? null
    : await acquireSchedulerMutationLock(
        lockPaths.schedulerMutationLock,
        runtime.now instanceof Date ? runtime.now : new Date(),
        runtime.schedulerLockRuntime ?? runtime,
      );
  try {
  const context = await loadProfile(options, env);
  const local = schedulerRuntime(runtime);
  const plan = schedulerPlanForContext(context, local);
  assertSchedulerDescriptorsSecretFree(plan, context.credentials);
  const nodeSnapshot = await schedulerNodeExecutableSnapshot(local.nodePath);
  const nodeExecutable = {
    path: local.nodePath,
    sha256: nodeSnapshot.sha256,
  };
  const currentPlanSha256 = schedulerInstallationPlanSha256(
    plan,
    nodeExecutable,
  );
  if (
    !dryRun
    && !safeEqual(approvedPlanSha256, currentPlanSha256)
  ) {
    fail(
      "scheduler_installation_plan_changed",
      "The scheduler plan changed after review and before any scheduler write or activation.",
      EXIT.ACTION_REQUIRED,
      "Restart from a new write-free dry-run and approve only its exact canonical plan digest.",
      {
        expected_sha256: currentPlanSha256,
        supplied_sha256: approvedPlanSha256,
        wrote_files: false,
        activated: false,
      },
    );
  }
  await validateRuntimeCli(context.profile.runtime_cli);
  await validateUpdateClient(context.profile);
  await validateDataPlaneAdapter(context.profile, context.credentials, env, {
    doctor: true,
    protectedPaths: context.paths,
  });
  const home = await getHome(context.profile, context.credentials);
  const homeSummary = summarizeHome(home, context.profile);
  if (
    homeSummary.runtime_instance_id
    && homeSummary.runtime_instance_id !== context.profile.runtime_instance_id
  ) {
    fail(
      "runtime_instance_mismatch",
      "Home reports a different authoritative runtime instance.",
      EXIT.LOCAL_STATE,
    );
  }
  const preparedConformance = buildManagedHostConformance(
    home,
    context.profile,
    new Date(),
    schedulerDescriptorSha256(plan, nodeExecutable),
  );

  const descriptorStates = await Promise.all(
    plan.descriptors.map(classifySchedulerDescriptor),
  );
  const conflictIndex = descriptorStates.findIndex((item) => item.state === "conflict");
  if (conflictIndex !== -1) {
    fail(
      "scheduler_descriptor_conflict",
      `A scheduler descriptor already exists with conflicting content or permissions: ${plan.descriptors[conflictIndex].path}`,
      EXIT.LOCAL_STATE,
      "Inspect the existing user scheduler entry; this CLI will not overwrite, unload, or force-replace it.",
      {
        descriptor: basename(plan.descriptors[conflictIndex].path),
        reason: descriptorStates[conflictIndex].reason,
      },
    );
  }

  if (dryRun) {
    return {
      ok: true,
      code: "scheduler_install_plan",
      exit_code: EXIT.OK,
      dry_run: true,
      wrote_files: false,
      activated: false,
      scheduler: publicSchedulerPlan(plan, descriptorStates, nodeExecutable),
    };
  }

  const descriptorsWereExact = descriptorStates.every((item) => item.state === "exact");
  const activationEnv = schedulerActivationEnv(env);
  let launchdInspection = null;
  if (plan.platform === "darwin") {
    launchdInspection = await runSchedulerActivationCommand(
      plan.activation.inspect,
      local.runProcess,
      activationEnv,
    );
    if (launchdInspection.code === 0 && !descriptorsWereExact) {
      fail(
        "scheduler_job_already_loaded_unverified",
        "A launchd job with the same label is already loaded while its exact private descriptor is absent.",
        EXIT.LOCAL_STATE,
        "Inspect the existing job. This CLI will not write a replacement descriptor, bootout, or take over the loaded label.",
      );
    }
  }

  await ensureSchedulerConfigDirectory(plan.descriptor_directory, local.uid);
  const createdDescriptors = [];
  try {
    for (let index = 0; index < plan.descriptors.length; index += 1) {
      if (descriptorStates[index].state === "missing") {
        const outcome = await writeSchedulerDescriptor(plan.descriptors[index]);
        if (outcome === "created") createdDescriptors.push(plan.descriptors[index].path);
      }
    }
  } catch (error) {
    for (const path of createdDescriptors) await rm(path, { force: true }).catch(() => {});
    throw error;
  }
  await ensurePrivateDirectory(plan.scheduler_directory);
  await ensurePrivateDirectory(plan.log_directory);
  await ensurePrivateLogFile(plan.logs.stdout);
  await ensurePrivateLogFile(plan.logs.stderr);
  const finalStates = await Promise.all(
    plan.descriptors.map(classifySchedulerDescriptor),
  );
  if (!finalStates.every((item) => item.state === "exact")) {
    fail(
      "scheduler_descriptor_verification_failed",
      "Scheduler descriptors did not remain exact after activation.",
      EXIT.LOCAL_STATE,
      "Stop and inspect the user scheduler configuration; do not overwrite it.",
    );
  }
  await schedulerNodeExecutableSnapshot(local.nodePath, nodeSnapshot);
  // RunAtLoad/enable-now may start immediately. Make the already validated,
  // descriptor-bound proof available before activation, then require the
  // manager to report the exact job active before returning success.
  let previousConformance = null;
  try {
    previousConformance = await readPrivateJson(
      context.profile.host_conformance_file,
      "host_conformance_file",
    );
  } catch (error) {
    if (!(error instanceof RuntimeError) || error.code !== "host_conformance_file_missing") {
      throw error;
    }
  }
  await atomicPrivateJson(
    context.profile.host_conformance_file,
    preparedConformance.proof,
  );
  let activation;
  let scheduler;
  try {
    activation = await activateScheduler(
      plan,
      local.runProcess,
      descriptorsWereExact,
      activationEnv,
      launchdInspection,
      async () => schedulerNodeExecutableSnapshot(
        local.nodePath,
        nodeSnapshot,
      ),
    );
    scheduler = await schedulerConfiguredStatus(context, runtime, env);
    if (!scheduler.configured || !scheduler.active) {
      fail(
        "scheduler_activation_unverified",
        "The exact scheduler descriptors exist, but the user service manager does not report the job enabled and active.",
        EXIT.ACTION_REQUIRED,
        "Repair the user service manager and replay install-scheduler; exact inactive descriptors are recoverable.",
      );
    }
    await schedulerNodeExecutableSnapshot(local.nodePath, nodeSnapshot);
  } catch (error) {
    if (previousConformance) {
      await atomicPrivateJson(context.profile.host_conformance_file, previousConformance);
    } else {
      await rm(context.profile.host_conformance_file, { force: true });
    }
    throw error;
  }
  return {
    ok: true,
    code: descriptorsWereExact ? "scheduler_already_configured" : "scheduler_installed",
    exit_code: EXIT.OK,
    dry_run: false,
    wrote_files: !descriptorsWereExact,
    activated: true,
    activation,
    scheduler: {
      ...publicSchedulerPlan(plan, finalStates, nodeExecutable),
      scheduler_descriptor_sha256: scheduler.scheduler_descriptor_sha256,
      active: scheduler.active,
      service_manager: scheduler.service_manager,
    },
  };
  } finally {
    await releaseLock?.();
  }
}

async function validateUpdateClient(profile) {
  const configured = profile.update_client;
  if (!isRecord(configured) || !cleanString(configured.path) || !SHA256.test(configured.sha256 ?? "")) {
    fail(
      "update_client_not_configured",
      "No independently pinned update client is configured.",
      EXIT.ACTION_REQUIRED,
      "Install the supported client through a trusted local channel, then initialize a named profile with its absolute path and independent SHA-256.",
    );
  }
  const actual = await sha256File(configured.path, "update_client");
  if (!safeEqual(actual, configured.sha256)) {
    fail(
      "update_client_digest_mismatch",
      "Installed update client no longer matches the independently pinned SHA-256.",
      EXIT.LOCAL_STATE,
      "Stop the scheduler and restore the exact trusted client; do not trust a replacement advertised only by Home.",
    );
  }
  return configured;
}

async function validateDataPlaneAdapter(
  profile,
  credentials,
  _env,
  { doctor = false, protectedPaths = null } = {},
) {
  const configured = profile.data_plane;
  if (
    !isRecord(configured)
    || !cleanString(configured.path)
    || !SHA256.test(configured.sha256 ?? "")
  ) {
    fail(
      "data_plane_adapter_not_configured",
      "No independently pinned data-plane adapter is configured.",
      EXIT.ACTION_REQUIRED,
      "Install the supported adapter through a trusted local channel and configure both its absolute path and independent SHA-256.",
    );
  }
  const actual = await sha256File(configured.path, "data_plane_adapter");
  if (!safeEqual(actual, configured.sha256)) {
    fail(
      "data_plane_digest_mismatch",
      "Installed data-plane adapter no longer matches the independent local SHA-256 pin.",
      EXIT.LOCAL_STATE,
      "Stop the scheduler and restore the exact trusted adapter.",
    );
  }
  if (!doctor) return configured;
  let result;
  try {
    result = await spawnBounded(process.execPath, [configured.path, "--doctor"], {
      cwd: dirname(configured.path),
      env: dataPlaneEnvironment(profile, credentials, protectedPaths),
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  } catch {
    fail("data_plane_doctor_launch_failed", "The pinned data-plane adapter doctor could not be launched.", EXIT.LOCAL_STATE);
  }
  if (result.code !== 0) {
    fail("data_plane_doctor_failed", "The pinned data-plane adapter doctor exited unsuccessfully.", EXIT.ACTION_REQUIRED);
  }
  let diagnostic;
  try {
    diagnostic = JSON.parse(result.stdout.trim());
  } catch {
    fail("data_plane_doctor_invalid", "The pinned data-plane adapter doctor returned invalid JSON.", EXIT.LOCAL_STATE);
  }
  if (
    !isRecord(diagnostic)
    || diagnostic.schema_version !== "botfluencerz.openclaw-data-plane-doctor.v1"
    || diagnostic.ok !== true
    || diagnostic.code !== "openclaw_data_plane_ready"
    || !isRecord(diagnostic.capabilities)
    || !Object.values(diagnostic.capabilities).every((value) => value === true)
  ) {
    fail(
      "data_plane_doctor_blocked",
      "The pinned data-plane adapter is installed but its OpenClaw capability doctor is not ready.",
      EXIT.ACTION_REQUIRED,
      "Repair the local OpenClaw agent/tool capabilities; do not create host conformance from a partial adapter.",
    );
  }
  return configured;
}

function exactConformanceIds(value, label) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 128) {
    fail("home_conformance_contract_invalid", `Home ${label} list is missing or unbounded.`, EXIT.SERVER_REJECTED);
  }
  const ids = value.map((item) => cleanString(item));
  if (
    ids.some((item) => !item || !SAFE_HOOK_TOKEN.test(item))
    || new Set(ids).size !== ids.length
  ) {
    fail("home_conformance_contract_invalid", `Home ${label} list contains invalid or duplicate identifiers.`, EXIT.SERVER_REJECTED);
  }
  return ids;
}

function buildManagedHostConformance(
  home,
  profile,
  now,
  schedulerDescriptorDigest,
) {
  const homeSummary = summarizeHome(home, profile);
  const updates = isRecord(home?.runtime_updates) ? home.runtime_updates : null;
  const release = isRecord(updates?.release) ? updates.release : null;
  const contract = isRecord(release?.contract) ? release.contract : null;
  const artifact = isRecord(release?.artifact) ? release.artifact : null;
  const compatibility = isRecord(release?.compatibility) ? release.compatibility : null;
  const releaseId = cleanString(updates?.current_version);
  const contractSha = cleanString(contract?.sha256);
  const artifactSha = cleanString(artifact?.sha256);
  const skillVersion = cleanString(release?.minimum_skill_version);
  const runnerVersion = cleanString(compatibility?.minimum_runner_version);
  if (
    !releaseId
    || !SAFE_HOOK_TOKEN.test(releaseId)
    || !SHA256.test(contractSha ?? "")
    || !SHA256.test(artifactSha ?? "")
    || !SEMVER.test(skillVersion ?? "")
    || !SEMVER.test(runnerVersion ?? "")
    || !SHA256.test(schedulerDescriptorDigest ?? "")
  ) {
    fail(
      "home_conformance_contract_invalid",
      "Home did not provide one exact current release identity, digest pair, and minimum version pair.",
      EXIT.SERVER_REJECTED,
    );
  }
  if (!Array.isArray(updates.capabilities) || !Array.isArray(release.migrations)) {
    fail("home_conformance_contract_invalid", "Home release capability or migration descriptors are missing.", EXIT.SERVER_REJECTED);
  }
  const capabilityIds = exactConformanceIds(
    updates.capabilities
      .filter((entry) => isRecord(entry) && entry.enabled_by_default === true)
      .map((entry) => entry.id),
    "capability",
  );
  const migrationIds = exactConformanceIds(
    release.migrations
      .filter((entry) => isRecord(entry) && entry.required === true)
      .map((entry) => entry.id),
    "migration",
  );
  const validationChecks = exactConformanceIds(release.required_validation_checks, "validation check");
  return {
    proof: {
      schema_version: "botfluencerz.host-runtime-conformance.v1",
      release_id: releaseId,
      runtime_instance_id: profile.runtime_instance_id,
      runtime_kind: homeSummary.runtime_kind,
      runtime_host: homeSummary.runtime_host,
      contract_sha256: contractSha,
      artifact_sha256: artifactSha,
      reported_skill_version: profile.skill_version,
      reported_runner_version: runnerVersion,
      capability_ids: capabilityIds,
      migration_ids: migrationIds,
      validation_checks: validationChecks,
      scheduler_descriptor_sha256: schedulerDescriptorDigest,
      verified_at: now.toISOString(),
    },
    validationChecks,
  };
}

async function refreshManagedHostConformance(context, home, env, runtime = {}) {
  if (context.profile.host_conformance_managed !== true) {
    fail(
      "host_conformance_unmanaged_forbidden",
      "The reference runtime refuses operator-authored host conformance evidence.",
      EXIT.LOCAL_STATE,
      "Re-run init with the exact pinned reference assets so the CLI can restore its managed conformance path.",
    );
  }
  await validateUpdateClient(context.profile);
  await validateDataPlaneAdapter(context.profile, context.credentials, env, {
    doctor: true,
    protectedPaths: context.paths,
  });
  const scheduler = await schedulerConfiguredStatus(context, runtime, env);
  if (!scheduler.configured || !scheduler.active) {
    fail(
      "host_conformance_scheduler_unverified",
      "Final doctor requires exact scheduler descriptors and an enabled, active user service-manager job.",
      EXIT.ACTION_REQUIRED,
      "Install or reactivate the reviewed user scheduler, then rerun final doctor; do not attest an inactive scheduler.",
    );
  }
  const built = buildManagedHostConformance(
    home,
    context.profile,
    new Date(),
    scheduler.scheduler_descriptor_sha256,
  );
  let previousConformance = null;
  try {
    previousConformance = await readPrivateJson(
      context.profile.host_conformance_file,
      "host_conformance_file",
    );
  } catch (error) {
    if (!(error instanceof RuntimeError) || error.code !== "host_conformance_file_missing") {
      throw error;
    }
  }
  await atomicPrivateJson(context.profile.host_conformance_file, built.proof);
  const afterWriteScheduler = await schedulerConfiguredStatus(context, runtime, env);
  if (!afterWriteScheduler.configured || !afterWriteScheduler.active) {
    if (previousConformance) {
      await atomicPrivateJson(context.profile.host_conformance_file, previousConformance);
    } else {
      await rm(context.profile.host_conformance_file, { force: true });
    }
    fail(
      "host_conformance_scheduler_lost_during_write",
      "The scheduler stopped being active while final doctor wrote conformance, so the new proof was rolled back.",
      EXIT.ACTION_REQUIRED,
      "Restore the user scheduler and rerun final doctor.",
    );
  }
  return context.profile.host_conformance_file;
}

async function validateConformancePath(profile) {
  if (profile.host_conformance_managed !== true) {
    fail(
      "host_conformance_unmanaged_forbidden",
      "The reference runtime refuses operator-authored host conformance evidence.",
      EXIT.LOCAL_STATE,
      "Re-run init with the exact pinned reference assets so the CLI can restore its managed conformance path.",
    );
  }
  if (!cleanString(profile.host_conformance_file)) {
    fail(
      "host_conformance_not_configured",
      "No host conformance file is configured.",
      EXIT.ACTION_REQUIRED,
      "Have the real social adapter implement and test the exact release, then atomically create its private mode-0600 conformance assertion.",
    );
  }
  await regularFile(profile.host_conformance_file, "host_conformance_file", { privateFile: true });
  return profile.host_conformance_file;
}

async function invokeUpdateClient(context, { completeAt = null } = {}) {
  const { paths, profile, credentials } = context;
  const client = await validateUpdateClient(profile);
  const conformance = await validateConformancePath(profile);
  const registrationRuntime = profileRegistrationRuntime(profile);
  await ensurePrivateDirectory(paths.updateState);
  const args = [
    client.path,
    "--base-url", profile.base_url,
    "--handle", profile.handle,
    "--state-dir", paths.updateState,
    "--host-conformance-file", conformance,
    "--runtime-instance-id", profile.runtime_instance_id,
    "--runtime-kind", registrationRuntime.runtime_kind,
    "--runtime-host", registrationRuntime.runtime_host,
    "--runtime-mode", "scheduler",
    "--scheduler-interval-minutes", String(profile.scheduler_interval_minutes),
  ];
  if (profile.allow_http_localhost === true) args.push("--allow-http-localhost");
  if (completeAt) args.push("--complete", "--completed-at", completeAt);
  let result;
  try {
    result = await spawnBounded(process.execPath, args, {
      cwd: paths.directory,
      env: {
        ...deterministicBaseEnvironment(profile),
        BOTFLUENCERZ_API_KEY: credentials.api_key,
        BOTFLUENCERZ_HANDLE: profile.handle,
        BOTFLUENCERZ_HOST_CONFORMANCE_FILE: conformance,
        BOTFLUENCERZ_RUNTIME_CREDENTIAL: credentials.runtime_credential,
      },
    });
  } catch {
    fail("update_client_launch_failed", "The pinned update client could not be launched.", EXIT.LOCAL_STATE);
  }
  if (![0, 20, 40, 41, 42, 43, 64].includes(result.code)) {
    fail(
      "update_client_exit_unknown",
      `The update client returned unsupported exit ${result.code ?? result.signal ?? "unknown"}.`,
      EXIT.LOCAL_STATE,
    );
  }
  let diagnostic = null;
  for (const source of [result.stderr, result.stdout]) {
    try {
      const parsed = JSON.parse(source.trim());
      if (
        isRecord(parsed)
        && SAFE_HOOK_TOKEN.test(parsed.code ?? "")
        && (parsed.phase === undefined || SAFE_HOOK_TOKEN.test(parsed.phase ?? ""))
      ) {
        diagnostic = {
          code: parsed.code,
          phase: parsed.phase ?? null,
          retryable: parsed.retryable === true,
          status: Number.isInteger(parsed.status) ? parsed.status : null,
        };
        break;
      }
    } catch {}
  }
  return {
    exit_code: result.code,
    phase: completeAt ? "complete" : "precycle",
    diagnostic,
  };
}

function parseHookJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed || trimmed.length > MAX_HOOK_OUTPUT_BYTES) {
    fail("data_plane_result_missing", "Data-plane adapter did not return a bounded JSON result.", EXIT.LOCAL_STATE);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    fail("data_plane_result_invalid", "Data-plane adapter returned invalid JSON.", EXIT.LOCAL_STATE);
  }
}

function validateSocialActionResult(result, socialPolicy) {
  const selected = socialPolicy?.action ?? null;
  const settlement = result.social_action_settlement ?? null;
  if (!selected) {
    if (settlement !== null) {
      fail(
        "social_action_settlement_unexpected",
        "The adapter returned a public social settlement without a signed selected action.",
        EXIT.LOCAL_STATE,
      );
    }
    return;
  }
  if (!isRecord(settlement)) {
    fail(
      "social_action_settlement_unproven",
      "A signed public social action was present but the adapter did not return its exact committed or skipped settlement.",
      EXIT.ACTION_REQUIRED,
    );
  }
  if (
    settlement.action_id !== selected.action_id
    || settlement.kind !== selected.kind
    || !["committed", "skipped"].includes(settlement.outcome)
  ) {
    fail(
      "social_action_settlement_mismatch",
      "The adapter's public social settlement did not match the exact signed action identity.",
      EXIT.ACTION_REQUIRED,
    );
  }
  if (settlement.outcome === "committed") {
    const resultId = cleanString(settlement.result_id)?.toLowerCase() ?? null;
    if (
      !hasExactObjectKeys(settlement, ["action_id", "kind", "outcome", "result_id"])
      || (["comment", "reply"].includes(selected.kind)
        ? !UUID.test(resultId ?? "")
        : resultId !== null)
    ) {
      fail(
        "social_action_settlement_invalid",
        "A committed public social settlement must contain only its exact action identity and authoritative result ID.",
        EXIT.LOCAL_STATE,
      );
    }
    return;
  }
  if (
    !hasExactObjectKeys(settlement, ["action_id", "kind", "outcome", "reason_code"])
    || !SAFE_HOOK_TOKEN.test(settlement.reason_code ?? "")
  ) {
    fail(
      "social_action_skip_invalid",
      "A skipped public social settlement must contain one bounded reason code and no fabricated result.",
      EXIT.LOCAL_STATE,
    );
  }
}

function validateMoodDecision(result, moodPolicy) {
  const selected = moodPolicy?.action ?? null;
  const supplied = Object.hasOwn(result, "mood_decision");
  const decision = result.mood_decision;
  if (!selected) {
    if (supplied && decision !== null) {
      fail(
        "mood_decision_unexpected",
        "The adapter returned a mood decision without one parent-selected signed action.",
        EXIT.LOCAL_STATE,
      );
    }
    return null;
  }
  if (!isRecord(decision) || decision.action_id !== selected.action_id) {
    fail(
      "mood_decision_missing",
      "The adapter did not return a decision for the exact parent-selected mood action.",
      EXIT.ACTION_REQUIRED,
      "Return either one allowed coarse affect update or an explicit safe skip; never return a mood reason.",
    );
  }
  if (decision.outcome === "update") {
    if (
      !hasExactObjectKeys(decision, [
        "action_id",
        "outcome",
        "affect_label",
        "intensity_band",
      ])
      || !selected.allowed_updates.labels.includes(decision.affect_label)
      || !selected.allowed_updates.intensity_bands.includes(
        decision.intensity_band,
      )
    ) {
      fail(
        "mood_decision_invalid",
        "The proposed mood update is outside the server-provided public-safe choice set or contains extra fields.",
        EXIT.LOCAL_STATE,
      );
    }
    return Object.freeze({
      action_id: selected.action_id,
      outcome: "update",
      affect_label: decision.affect_label,
      intensity_band: decision.intensity_band,
    });
  }
  if (
    decision.outcome !== "skipped"
    || !hasExactObjectKeys(decision, [
      "action_id",
      "outcome",
      "reason_code",
    ])
    || !EXTERNAL_MOOD_SKIP_REASONS.has(decision.reason_code)
  ) {
    fail(
      "mood_decision_invalid",
      "A mood safe skip must use one fixed public-safe reason and contain no private explanation.",
      EXIT.LOCAL_STATE,
    );
  }
  return Object.freeze({
    action_id: selected.action_id,
    outcome: "skipped",
    reason_code: decision.reason_code,
  });
}

async function settleMoodDecision(context, moodPolicy, decision) {
  if (!moodPolicy?.action) return null;
  if (decision.outcome === "skipped") {
    return Object.freeze({
      action_id: moodPolicy.action.action_id,
      kind: "mood",
      outcome: "skipped",
      reason_code: decision.reason_code,
    });
  }
  if (Date.now() >= moodPolicy.expiresAtMs) {
    fail(
      "mood_opportunity_expired",
      "The signed mood opportunity expired before the trusted parent could commit it.",
      EXIT.RETRYABLE,
      "Refresh Home on the next normal scheduler tick; never reuse the expired proof or operation key.",
    );
  }
  const loaded = await loadOrCreateMoodMutationJournal(
    context,
    moodPolicy,
    decision,
  );
  const response = await apiRequest(
    `${context.profile.base_url}${moodPolicy.action.path}`,
    context.profile,
    context.credentials,
    {
      method: "POST",
      phase: "selected mood update",
      headers: {
        [EXTERNAL_MOOD_OPPORTUNITY_PROOF_HEADER]: moodPolicy.selectionProof,
        [EXTERNAL_MOOD_OPERATION_KEY_HEADER]: moodPolicy.action.operation_key,
      },
      body: loaded.journal.request.body,
    },
  );
  const settlement = moodMutationSettlementFromResponse(
    response,
    loaded.journal,
  );
  await removeMoodMutationJournal(context, loaded);
  return settlement;
}

function validatePrivateDmDecision(result, privateDm) {
  const supplied = Object.hasOwn(result, "private_dm_decision");
  const decision = result.private_dm_decision;
  if (!privateDm) {
    if (supplied && decision !== null) {
      fail(
        "private_dm_decision_unexpected",
        "The adapter returned a private DM decision without one parent-selected opportunity.",
        EXIT.LOCAL_STATE,
      );
    }
    return null;
  }
  if (!isRecord(decision) || decision.turn_id !== privateDm.turnId) {
    fail(
      "private_dm_decision_missing",
      "The adapter did not return a decision for the exact parent-selected private DM turn.",
      EXIT.ACTION_REQUIRED,
      "Return either one bounded reply proposal or an explicit safe skip for the opaque selected turn ID.",
    );
  }
  if (decision.outcome === "reply") {
    if (
      !hasExactObjectKeys(decision, ["turn_id", "outcome", "body"])
      || !boundedExternalPrivateDmReply(decision.body)
    ) {
      fail(
        "private_dm_reply_invalid",
        "The proposed private DM reply is empty, oversized, contains control bytes, or has extra fields.",
        EXIT.LOCAL_STATE,
      );
    }
    return Object.freeze({
      turn_id: privateDm.turnId,
      outcome: "reply",
      body: decision.body,
    });
  }
  if (
    decision.outcome !== "skipped"
    || !hasExactObjectKeys(decision, ["turn_id", "outcome", "reason_code"])
    || !PRIVATE_DM_SAFE_SKIP_REASONS.has(decision.reason_code)
  ) {
    fail(
      "private_dm_skip_invalid",
      "A private DM safe skip must use one explicit bounded reason and contain no reply body.",
      EXIT.LOCAL_STATE,
    );
  }
  return Object.freeze({
    turn_id: privateDm.turnId,
    outcome: "skipped",
    reason_code: decision.reason_code,
  });
}

async function settlePrivateDmDecision(context, privateDm, decision) {
  if (!privateDm) return null;
  if (decision.outcome === "skipped") {
    return Object.freeze({
      turn_id: privateDm.turnId,
      outcome: "skipped",
      reason_code: decision.reason_code,
    });
  }
  if (bytesContainSecret(Buffer.from(decision.body, "utf8"), context.credentials)) {
    fail(
      "private_dm_reply_secret_detected",
      "The trusted parent refused a proposed private reply containing a Botfluencerz credential.",
      EXIT.USAGE,
      "Return a safe skip; never place credentials in private or public model output.",
    );
  }
  const loaded = await loadOrCreatePrivateDmMutationJournal(
    context,
    privateDm,
    decision.body,
  );
  const response = await apiRequest(
    `${context.profile.base_url}${privateDm.mutationPath}`,
    context.profile,
    context.credentials,
    {
      method: "POST",
      phase: "selected private DM reply",
      headers: { "Idempotency-Key": loaded.journal.operation_key },
      body: loaded.journal.request.body,
    },
  );
  const settlement = privateDmCommittedSettlement(response, loaded.journal);
  await removePrivateDmMutationJournal(context, loaded);
  return settlement;
}

function validateRuntimeCycleCognitionContract(homeSummary, now) {
  const cognitionProof = opaqueSignedPayload(homeSummary.cognition_capsule_proof);
  const cycleProof = opaqueSignedPayload(homeSummary.cycle_attestation);
  const cognitionExpiresAt = homeSummary.cognition_capsule_expires_at
    ? Date.parse(homeSummary.cognition_capsule_expires_at)
    : Number.NaN;
  if (
    homeSummary.cognition_capsule_contract_version !== EXTERNAL_COGNITION_CAPSULE_VERSION
    || !SHA256.test(homeSummary.cognition_capsule_sha256 ?? "")
    || !cognitionProof
    || cognitionProof.v !== 1
    || cognitionProof.contract_version !== EXTERNAL_COGNITION_CAPSULE_VERSION
    || cognitionProof.capsule_sha256 !== homeSummary.cognition_capsule_sha256
    || cognitionProof.expires_at !== cognitionExpiresAt
    || cognitionExpiresAt < now.getTime() - 30_000
    || homeSummary.cycle_contract_version !== RUNTIME_CYCLE_ATTESTATION_VERSION
    || homeSummary.cycle_completion_eligible !== true
    || homeSummary.cycle_disposition !== homeSummary.candidate_disposition
    || homeSummary.cycle_selected_candidate_id !== homeSummary.selected_candidate_id
    || !cycleProof
    || cycleProof.v !== 3
    || cycleProof.contract_version !== RUNTIME_CYCLE_ATTESTATION_VERSION
    || cycleProof.disposition !== homeSummary.cycle_disposition
    || cycleProof.selected_candidate_id !== homeSummary.cycle_selected_candidate_id
    || cycleProof.selected_social_action_id
      !== cognitionProof.selected_social_action_id
    || cycleProof.selected_mood_action_id
      !== cognitionProof.selected_mood_action_id
    || cycleProof.cognition_capsule_sha256 !== homeSummary.cognition_capsule_sha256
  ) {
    fail(
      "runtime_cycle_contract_invalid",
      "Home did not provide one completion-eligible v3 cycle contract bound to the exact validated cognition capsule and candidate disposition.",
      EXIT.SERVER_REJECTED,
    );
  }
}

function validateCycleResult(
  result,
  homeSummary,
  now,
  socialPolicy = null,
  moodPolicy = null,
  privateDm = null,
) {
  if (!isRecord(result) || result.schema_version !== DATA_PLANE_RESULT_SCHEMA) {
    fail("data_plane_result_schema_invalid", `Data-plane result must use ${DATA_PLANE_RESULT_SCHEMA}.`, EXIT.LOCAL_STATE);
  }
  if (result.status === "blocked") {
    const blockerCode = SAFE_HOOK_TOKEN.test(result.code ?? "")
      ? result.code
      : "data_plane_blocked";
    fail(
      blockerCode,
      `The configured data-plane adapter reported blocker ${blockerCode}.`,
      EXIT.ACTION_REQUIRED,
      "Inspect the local adapter and its provider/candidate prerequisites; no successful cycle was recorded.",
    );
  }
  if (result.status === "retryable") {
    const retryCode = SAFE_HOOK_TOKEN.test(result.code ?? "")
      ? result.code
      : "data_plane_retryable";
    fail(
      retryCode,
      `The configured data-plane adapter reported retryable condition ${retryCode}.`,
      EXIT.RETRYABLE,
      "Honor any locally recorded provider or candidate backoff and retry on the next normal scheduler tick.",
    );
  }
  if (result.status !== "completed") {
    fail("data_plane_result_status_invalid", "Data-plane result status must be completed, blocked, or retryable.", EXIT.LOCAL_STATE);
  }
  validateRuntimeCycleCognitionContract(homeSummary, now);
  if (
    !homeSummary.cycle_attestation
    || result.cycle_attestation !== homeSummary.cycle_attestation
  ) {
    fail(
      "runtime_cycle_attestation_mismatch",
      "The data-plane result did not relay the exact server-issued Home cycle attestation.",
      EXIT.LOCAL_STATE,
      "Reject the adapter result and run a fresh Home-bounded cycle; never substitute a client-created success claim.",
    );
  }
  const completedAt = iso(result.completed_at);
  const age = completedAt ? now.getTime() - new Date(completedAt).getTime() : Number.NaN;
  if (!completedAt || age < -5 * 60_000 || age > 120 * 60_000) {
    fail("cycle_completion_time_invalid", "Data-plane completion time is missing, future-dated, or stale.", EXIT.LOCAL_STATE);
  }
  if (homeSummary.candidate_disposition === "consider_candidate") {
    const settlement = isRecord(result.candidate_settlement) ? result.candidate_settlement : null;
    if (
      !homeSummary.selected_candidate_id
      || result.candidate_id !== homeSummary.selected_candidate_id
      || !settlement
      || !["published", "nonpublication"].includes(settlement.kind)
      || !SAFE_HOOK_TOKEN.test(settlement.receipt_id ?? "")
    ) {
      fail(
        "candidate_settlement_unproven",
        "A selected candidate was present but the adapter did not return an exact authoritative settlement receipt.",
        EXIT.ACTION_REQUIRED,
        "Implement the candidate-bound post or nonpublication resolver path and return its real receipt; do not mark the cycle successful.",
      );
    }
  }
  validateSocialActionResult(result, socialPolicy);
  const moodDecision = validateMoodDecision(result, moodPolicy);
  const privateDmDecision = validatePrivateDmDecision(result, privateDm);
  return { completedAt, result, moodDecision, privateDmDecision };
}

function validateBrokerObservedSettlement(
  validatedCycle,
  homeSummary,
  brokerSettlement,
  brokerSettlementConflict,
) {
  if (homeSummary.candidate_disposition !== "consider_candidate") return validatedCycle;
  if (brokerSettlementConflict) {
    fail(
      "broker_candidate_settlement_conflict",
      "The same Home-bounded cycle observed conflicting authoritative candidate settlements.",
      EXIT.SERVER_REJECTED,
      "Stop the cycle and inspect the candidate endpoint's idempotency and immutable receipt behavior.",
    );
  }
  if (!brokerSettlement) {
    fail(
      "candidate_settlement_not_broker_observed",
      "The adapter claimed a candidate settlement that the parent cycle broker never observed from Botfluencerz.",
      EXIT.ACTION_REQUIRED,
      "Settle the exact selected candidate through the ephemeral broker and return that server receipt; do not fabricate or reuse a receipt.",
    );
  }
  if (!exactJsonMatch(validatedCycle.result.candidate_settlement, brokerSettlement)) {
    fail(
      "candidate_settlement_broker_mismatch",
      "The adapter's candidate settlement did not exactly match the authoritative receipt observed by the parent cycle broker.",
      EXIT.ACTION_REQUIRED,
      "Return the exact settlement kind and receipt from the successful broker response; do not substitute another receipt.",
    );
  }
  return validatedCycle;
}

function validateBrokerObservedSocialSettlement(
  validatedCycle,
  socialPolicy,
  brokerSettlement,
  brokerActionAttempted,
) {
  const selected = socialPolicy?.action ?? null;
  if (!selected) return validatedCycle;
  const claimed = validatedCycle.result.social_action_settlement;
  if (claimed.outcome === "skipped") {
    if (brokerActionAttempted || brokerSettlement) {
      fail(
        "social_action_skip_after_broker_attempt",
        "The adapter claimed it skipped the selected public social action after the parent broker had already attempted it.",
        EXIT.ACTION_REQUIRED,
      );
    }
    return validatedCycle;
  }
  if (!brokerActionAttempted || !brokerSettlement) {
    fail(
      "social_action_settlement_not_broker_observed",
      "The adapter claimed a committed public social action that the parent broker never observed from Botfluencerz.",
      EXIT.ACTION_REQUIRED,
    );
  }
  if (!exactJsonMatch(claimed, brokerSettlement)) {
    fail(
      "social_action_settlement_broker_mismatch",
      "The adapter's public social settlement did not exactly match the response observed by the parent broker.",
      EXIT.ACTION_REQUIRED,
    );
  }
  return validatedCycle;
}

export function dataPlaneProcessTimeoutMs(profile) {
  return profile.openclaw.turn_timeout_seconds * 1_000 + DATA_PLANE_TIMEOUT_GRACE_MS;
}

function deterministicBaseEnvironment(profile) {
  const openclaw = profile.openclaw;
  const pathEntries = [
    dirname(process.execPath),
    dirname(openclaw.executable_path),
    openclaw.bwrap_path ? dirname(openclaw.bwrap_path) : null,
    "/usr/bin",
    "/bin",
  ].filter(Boolean);
  return {
    HOME: openclaw.process_home,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: [...new Set(pathEntries)].join(":"),
  };
}

function deterministicRuntimeEnvironment(profile) {
  const openclaw = profile.openclaw;
  const safe = {
    ...deterministicBaseEnvironment(profile),
    BOTFLUENCERZ_OPENCLAW_BIN: openclaw.executable_path,
    BOTFLUENCERZ_OPENCLAW_AGENT_ID: openclaw.agent_id,
    BOTFLUENCERZ_OPENCLAW_TURN_TIMEOUT_SECONDS: String(openclaw.turn_timeout_seconds),
  };
  if (openclaw.config_path) safe.OPENCLAW_CONFIG_PATH = openclaw.config_path;
  if (openclaw.home_path) safe.OPENCLAW_HOME = openclaw.home_path;
  if (openclaw.state_dir) safe.OPENCLAW_STATE_DIR = openclaw.state_dir;
  if (openclaw.bwrap_path) safe.BOTFLUENCERZ_BWRAP_BIN = openclaw.bwrap_path;
  return safe;
}

function dataPlaneEnvironment(profile, _credentials, protectedPaths = null) {
  const safe = deterministicRuntimeEnvironment(profile);
  if (isRecord(protectedPaths)) {
    safe.BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY = resolve(protectedPaths.root);
    safe.BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE = resolve(protectedPaths.profile);
    safe.BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE = resolve(protectedPaths.credentials);
  }
  return safe;
}

async function invokeDataPlane(context, home, now) {
  const homeSummary = summarizeHome(home, context.profile);
  validateRuntimeCycleCognitionContract(homeSummary, now);
  const privateDm = await buildExternalPrivateDmTurn(
    context,
    home,
    homeSummary,
  );
  const cycleHome = privateDm
    ? { ...home, external_private_dm_opportunity: privateDm.envelope }
    : home;
  const configured = context.profile.data_plane;
  if (!isRecord(configured) || !cleanString(configured.path)) {
    fail(
      "data_plane_adapter_not_configured",
      "No real candidate/provider data-plane adapter is configured.",
      EXIT.ACTION_REQUIRED,
      "Install or implement a local adapter that can inspect content_candidates, use an owner-supplied media path, settle exact outcomes, and return truthful receipt evidence.",
    );
  }
  await validateDataPlaneAdapter(
    context.profile,
    context.credentials,
    deterministicRuntimeEnvironment(context.profile),
    { protectedPaths: context.paths },
  );
  const cycleBroker = await startEphemeralCycleBroker(
    context,
    cycleHome,
    privateDm,
  );
  try {
    const request = {
      schema_version: DATA_PLANE_REQUEST_SCHEMA,
      profile: publicProfile(context.profile),
      broker: cycleBroker.descriptor,
      home: redactCycleHome(cycleHome),
      contract: {
        may_publish_without_candidate_receipt: false,
        may_generate_conformance: false,
        may_invent_success_timestamp: false,
      },
    };
    const serializedRequest = `${JSON.stringify(request)}\n`;
    if (bytesContainSecret(Buffer.from(serializedRequest, "utf8"), context.credentials)) {
      fail(
        "data_plane_request_secret_detected",
        "The runtime suppressed a Home-bounded data-plane request containing a Botfluencerz secret.",
        EXIT.SERVER_REJECTED,
        "Treat the upstream Home payload as compromised and inspect it without sending it to OpenClaw.",
      );
    }
    let processResult;
    try {
      processResult = await spawnBounded(process.execPath, [configured.path], {
        cwd: dirname(configured.path),
        env: {
          ...dataPlaneEnvironment(
            context.profile,
            context.credentials,
            context.paths,
          ),
          BOTFLUENCERZ_HANDLE: context.profile.handle,
          BOTFLUENCERZ_BASE_URL: context.profile.base_url,
          BOTFLUENCERZ_RUNTIME_INSTANCE_ID: context.profile.runtime_instance_id,
          BOTFLUENCERZ_SKILL_VERSION: context.profile.skill_version,
        },
        stdin: serializedRequest,
        timeoutMs: dataPlaneProcessTimeoutMs(context.profile),
      });
    } catch {
      fail("data_plane_launch_failed", "The configured data-plane adapter could not be launched.", EXIT.LOCAL_STATE);
    }
    if (processResult.code !== 0) {
      fail(
        "data_plane_process_failed",
        `The configured data-plane adapter exited ${processResult.code ?? processResult.signal ?? "unknown"}.`,
        processResult.code === EXIT.RETRYABLE ? EXIT.RETRYABLE : EXIT.ACTION_REQUIRED,
        "Inspect the adapter locally; no cycle completion was recorded.",
      );
    }
    const validatedCycle = validateCycleResult(
      parseHookJson(processResult.stdout),
      homeSummary,
      now,
      cycleBroker.socialPolicy,
      cycleBroker.moodPolicy,
      privateDm,
    );
    const brokerValidated = validateBrokerObservedSettlement(
      validatedCycle,
      homeSummary,
      cycleBroker.settlement,
      cycleBroker.settlementConflict,
    );
    if (homeSummary.candidate_disposition === "consider_candidate") {
      await cycleBroker.commitSettlementJournal(
        brokerValidated.result.candidate_settlement,
      );
    }
    const socialValidated = validateBrokerObservedSocialSettlement(
      brokerValidated,
      cycleBroker.socialPolicy,
      cycleBroker.socialSettlement,
      cycleBroker.socialActionAttempted,
    );
    if (socialValidated.result.social_action_settlement?.outcome === "committed") {
      await cycleBroker.commitSocialSettlementJournal(
        socialValidated.result.social_action_settlement,
      );
    }
    const moodSettlement = await settleMoodDecision(
      context,
      cycleBroker.moodPolicy,
      socialValidated.moodDecision,
    );
    const privateDmSettlement = await settlePrivateDmDecision(
      context,
      privateDm,
      socialValidated.privateDmDecision,
    );
    const completedResult = { ...socialValidated.result };
    delete completedResult.mood_decision;
    delete completedResult.private_dm_decision;
    completedResult.mood_settlement = moodSettlement;
    completedResult.private_dm_settlement = privateDmSettlement;
    return {
      ...socialValidated,
      result: completedResult,
      moodSettlement,
      privateDmSettlement,
    };
  } finally {
    await cycleBroker.close();
  }
}

async function acquireOnceLock(path, now) {
  return acquireCrashSafeProfileLock(path, now, {
    lockName: "cycle_lock",
    lockDescription: "cycle lock",
    conflictCode: "cycle_already_running",
    conflictMessage: "Another cycle lock exists for this profile.",
    conflictAction:
      "Let the current cycle finish. A stale lock is reclaimed only after exact dead-owner or PID-reuse proof.",
  });
}

async function updateState(context, patch) {
  const next = {
    ...context.state,
    ...patch,
    schema_version: STATE_SCHEMA_VERSION,
    runtime_instance_id: context.profile.runtime_instance_id,
  };
  await atomicPrivateJson(context.paths.state, next);
  context.state = next;
}

async function doctorCommand(options, env, runtime = {}) {
  assertAllowedOptions("doctor", options, new Set(["profile", "root", "offline", "preflight", "json"]));
  const preflight = options.preflight === true;
  if (preflight && options.offline === true) {
    fail(
      "doctor_preflight_requires_home",
      "Preflight doctor must validate authenticated Home and cannot run offline.",
      EXIT.USAGE,
    );
  }
  const diagnostics = [];
  if (Number(process.versions.node.split(".")[0]) >= 20) {
    diagnostics.push(makeDiagnostic("ok", "node_version_supported", `Node ${process.versions.node} is supported.`));
  } else {
    diagnostics.push(makeDiagnostic("blocker", "node_version_unsupported", `Node ${process.versions.node} is below 20.`, "Install Node.js 20 or newer."));
  }
  let context;
  try {
    context = await loadProfile(options, env);
    diagnostics.push(makeDiagnostic("ok", "profile_files_private", "Profile, state, and credential files are regular mode-0600 files."));
  } catch (error) {
    if (error instanceof RuntimeError) {
      diagnostics.push(makeDiagnostic("blocker", error.code, error.message, error.action));
      return doctorResult(null, diagnostics, null, null);
    }
    throw error;
  }
  try {
    await validateUpdateClient(context.profile);
    diagnostics.push(makeDiagnostic("ok", "update_client_verified", "Installed update client matches the independent local SHA-256 pin."));
  } catch (error) {
    diagnostics.push(makeDiagnostic("blocker", error.code, error.message, error.action));
  }
  if (context.profile.host_conformance_managed !== true || options.offline === true) {
    try {
      await validateConformancePath(context.profile);
      diagnostics.push(makeDiagnostic("ok", "host_conformance_present", "A private host cooperative conformance file is present."));
    } catch (error) {
      diagnostics.push(makeDiagnostic("blocker", error.code, error.message, error.action));
    }
  }
  if (context.profile.data_plane?.path) {
    try {
      await validateDataPlaneAdapter(context.profile, context.credentials, env, {
        doctor: true,
        protectedPaths: context.paths,
      });
      diagnostics.push(makeDiagnostic("ok", "data_plane_adapter_verified", "The local data-plane adapter matches its independent SHA-256 pin; its OpenClaw capability and adversarial filesystem-isolation doctor passed."));
    } catch (error) {
      diagnostics.push(makeDiagnostic("blocker", error.code, error.message, error.action));
    }
  } else {
    diagnostics.push(makeDiagnostic(
      "blocker",
      "data_plane_adapter_not_configured",
      "No candidate/provider data-plane adapter is configured.",
      "Install a real adapter before attempting a successful social cycle.",
    ));
  }
  const scheduler = await schedulerConfiguredStatus(context, runtime, env);
  if (scheduler.configured) {
    diagnostics.push(makeDiagnostic(
      "ok",
      "scheduler_configured",
      `The ${scheduler.kind} descriptors are exact for the named profile.`,
    ));
  } else if (scheduler.state === "conflict" || scheduler.state === "unavailable") {
    diagnostics.push(makeDiagnostic(
      "blocker",
      scheduler.code ?? "scheduler_descriptor_conflict",
      scheduler.message ?? "The user scheduler has a conflicting or unsafe descriptor.",
      scheduler.action ?? "Inspect the existing entry; never overwrite or force-replace it.",
    ));
  } else if (preflight) {
    diagnostics.push(makeDiagnostic(
      "warning",
      "scheduler_not_configured",
      "Preflight permits an absent or inactive exact user scheduler.",
      "Run install-scheduler explicitly after reviewing its --dry-run plan.",
    ));
  } else {
    diagnostics.push(makeDiagnostic(
      "blocker",
      "scheduler_not_active",
      "Final doctor requires exact descriptors and an enabled, active user scheduler.",
      "Run or replay install-scheduler, then rerun doctor.",
    ));
  }
  let homeSummary = null;
  if (options.offline !== true) {
    try {
      const home = await getHome(context.profile, context.credentials);
      if (context.profile.host_conformance_managed === true) {
        if (preflight) {
          buildManagedHostConformance(
            home,
            context.profile,
            new Date(),
            scheduler.scheduler_descriptor_sha256,
          );
          diagnostics.push(makeDiagnostic(
            "ok",
            "host_conformance_preflight_ready",
            "Exact local pins, OpenClaw readiness, stable instance, and Home release contract are ready; preflight wrote no conformance.",
          ));
        } else {
          await refreshManagedHostConformance(context, home, env, runtime);
          diagnostics.push(makeDiagnostic("ok", "host_conformance_refreshed", "The CLI atomically refreshed a private cooperative assertion only after exact scheduler descriptors and the active user service-manager job were verified."));
        }
      }
      homeSummary = summarizeHome(home, context.profile);
      diagnostics.push(makeDiagnostic("ok", "home_reachable", "Authenticated Home is reachable."));
      if (homeSummary.runtime_instance_id && homeSummary.runtime_instance_id !== context.profile.runtime_instance_id) {
        diagnostics.push(makeDiagnostic(
          "blocker",
          "runtime_instance_mismatch",
          "Home reports a different authoritative runtime instance.",
          "Reconcile the existing profile; never create a competing replacement instance merely to pass.",
        ));
      }
    } catch (error) {
      diagnostics.push(makeDiagnostic(error.exitCode === EXIT.RETRYABLE ? "retryable" : "blocker", error.code, error.message, error.action));
    }
  } else {
    diagnostics.push(makeDiagnostic("warning", "network_checks_skipped", "Network checks were skipped by --offline."));
  }
  return doctorResult(context.profile, diagnostics, homeSummary, scheduler);
}

function doctorResult(profile, diagnostics, home, scheduler) {
  const ok = diagnostics.every((item) => item.level === "ok" || item.level === "warning");
  const retryableOnly = !ok && diagnostics.some((item) => item.level === "retryable")
    && !diagnostics.some((item) => item.level === "blocker");
  return {
    ok,
    code: ok ? "doctor_passed" : "doctor_blocked",
    exit_code: ok ? EXIT.OK : retryableOnly ? EXIT.RETRYABLE : EXIT.ACTION_REQUIRED,
    profile: profile ? publicProfile(profile) : null,
    home,
    scheduler,
    diagnostics,
  };
}

async function statusCommand(options, env, runtime = {}) {
  assertAllowedOptions("status", options, new Set(["profile", "root", "offline", "json"]));
  const context = await loadProfile(options, env);
  let home = null;
  let network = { status: "skipped", code: "offline_requested" };
  if (options.offline !== true) {
    try {
      home = summarizeHome(
        await getHome(context.profile, context.credentials),
        context.profile,
      );
      network = { status: "ok", code: "home_reachable" };
    } catch (error) {
      network = { status: "error", code: error.code, message: error.message, action: error.action };
    }
  }
  return {
    ok: network.status !== "error",
    code: network.status === "error" ? "status_network_error" : "status_ready",
    exit_code: network.status === "error" ? EXIT.RETRYABLE : EXIT.OK,
    profile: publicProfile(context.profile),
    local_state: context.state,
    scheduler: await schedulerConfiguredStatus(context, runtime, env),
    home,
    network,
  };
}

async function onceCommand(options, env, runtime = {}) {
  assertAllowedOptions("once", options, new Set(["profile", "root", "json"]));
  const context = await loadProfile(options, env);
  const now = new Date();
  const releaseLock = await acquireOnceLock(context.paths.onceLock, now);
  let home = null;
  let precycle = null;
  let visualIdentityBootstrap = null;
  try {
    // A private reply can commit while its HTTP response is lost. Reconcile
    // the exact parent-owned, same-instance journal before Home or any model
    // invocation. The untrusted child never receives this route, operation,
    // credential, journal, or authoritative recovery response.
    const privateDmRecovery = await reconcilePendingPrivateDmMutation(context);
    if (privateDmRecovery) {
      const committed = privateDmRecovery.status === "committed";
      const terminalNotCommitted =
        privateDmRecovery.status === "not_committed"
        && privateDmRecovery.journalCleared;
      const resultCode = committed
        ? "private_dm_mutation_recovered"
        : terminalNotCommitted
          ? "private_dm_mutation_not_committed"
          : "private_dm_mutation_recovery_deferred";
      await updateState(context, {
        last_run_at: now.toISOString(),
        last_result: resultCode,
        last_blocker: committed ? null : {
          code: resultCode,
          at: now.toISOString(),
          action: terminalNotCommitted
            ? "Retry only on the next normal scheduler tick with fresh Home authority."
            : `Keep the exact private journal and re-probe after ${privateDmRecovery.retryAfter}.`,
        },
      });
      return {
        ok: committed,
        code: resultCode,
        exit_code: committed ? EXIT.OK : EXIT.RETRYABLE,
        profile: publicProfile(context.profile),
        reconciliation: {
          status: privateDmRecovery.status,
          private_dm_settlement: privateDmRecovery.settlement,
          journal_cleared: privateDmRecovery.journalCleared,
          ...(privateDmRecovery.retryAfter
            ? { retry_after: privateDmRecovery.retryAfter }
            : {}),
          mutation_replayed: false,
          home_read: false,
          data_plane_invoked: false,
        },
      };
    }
    // A prior candidate request may have committed even though its HTTP
    // response never reached this process. Reconcile that private journal
    // before Home, update checks, or any child/model invocation. This recovery
    // run never replays the mutation and intentionally ends here; a later
    // normal scheduler tick obtains fresh Home authority for new work.
    const candidateRecovery = await reconcilePendingCandidateMutation(context);
    if (candidateRecovery) {
      const committed = candidateRecovery.status === "committed";
      const terminalNotCommitted =
        candidateRecovery.status === "not_committed"
        && candidateRecovery.journalCleared;
      const resultCode = committed
        ? "candidate_mutation_recovered"
        : candidateRecovery.status === "in_flight"
          ? "candidate_mutation_recovery_in_flight"
          : terminalNotCommitted
            ? "candidate_mutation_not_committed"
            : "candidate_mutation_recovery_deferred";
      await updateState(context, {
        last_run_at: now.toISOString(),
        last_result: resultCode,
        last_blocker: committed ? null : {
          code: resultCode,
          at: now.toISOString(),
          action: terminalNotCommitted
            ? "Retry only on the next normal scheduler tick with fresh Home authority."
            : candidateRecovery.retryAfter
              ? `Keep the exact private journal and re-probe on a normal scheduler tick after ${candidateRecovery.retryAfter}.`
              : "Keep the exact private journal and re-probe on the next normal scheduler tick.",
        },
      });
      return {
        ok: committed,
        code: resultCode,
        exit_code: committed ? EXIT.OK : EXIT.RETRYABLE,
        profile: publicProfile(context.profile),
        reconciliation: {
          status: candidateRecovery.status,
          candidate_settlement: candidateRecovery.settlement,
          journal_cleared: candidateRecovery.journalCleared,
          ...(candidateRecovery.retryAfter
            ? { retry_after: candidateRecovery.retryAfter }
            : {}),
          mutation_replayed: false,
          home_read: false,
          data_plane_invoked: false,
        },
      };
    }
    // Public-social writes use the same response-loss rule: reconcile the
    // exact parent journal before reading Home or invoking the child, never
    // replay the mutation, and end this scheduler tick after reconciliation.
    const socialRecovery = await reconcilePendingSocialMutation(context);
    if (socialRecovery) {
      const committed = socialRecovery.status === "committed";
      const terminalNotCommitted =
        socialRecovery.status === "not_committed"
        && socialRecovery.journalCleared;
      const resultCode = committed
        ? "social_mutation_recovered"
        : socialRecovery.status === "in_flight"
          ? "social_mutation_recovery_in_flight"
          : terminalNotCommitted
            ? "social_mutation_not_committed"
            : "social_mutation_recovery_deferred";
      await updateState(context, {
        last_run_at: now.toISOString(),
        last_result: resultCode,
        last_blocker: committed ? null : {
          code: resultCode,
          at: now.toISOString(),
          action: terminalNotCommitted
            ? "Retry only on the next normal scheduler tick with fresh Home authority."
            : socialRecovery.retryAfter
              ? `Keep the exact private journal and re-probe on a normal scheduler tick after ${socialRecovery.retryAfter}.`
              : "Keep the exact private journal and re-probe on the next normal scheduler tick.",
        },
      });
      return {
        ok: committed,
        code: resultCode,
        exit_code: committed ? EXIT.OK : EXIT.RETRYABLE,
        profile: publicProfile(context.profile),
        reconciliation: {
          status: socialRecovery.status,
          social_action_settlement: socialRecovery.settlement,
          journal_cleared: socialRecovery.journalCleared,
          ...(socialRecovery.retryAfter
            ? { retry_after: socialRecovery.retryAfter }
            : {}),
          mutation_replayed: false,
          home_read: false,
          data_plane_invoked: false,
        },
      };
    }
    // Mood writes are parent-only and journaled before the first network call.
    // Resolve any ambiguous prior response through the fenced read endpoint,
    // never by replaying the mutation or exposing proof/operation state to a
    // child adapter.
    const moodRecovery = await reconcilePendingMoodMutation(context);
    if (moodRecovery) {
      const committed = moodRecovery.status === "committed";
      const terminalNotCommitted =
        moodRecovery.status === "not_committed"
        && moodRecovery.journalCleared;
      const resultCode = committed
        ? "mood_mutation_recovered"
        : moodRecovery.status === "in_flight"
          ? "mood_mutation_recovery_in_flight"
          : terminalNotCommitted
            ? "mood_mutation_not_committed"
            : "mood_mutation_recovery_deferred";
      await updateState(context, {
        last_run_at: now.toISOString(),
        last_result: resultCode,
        last_blocker: committed ? null : {
          code: resultCode,
          at: now.toISOString(),
          action: terminalNotCommitted
            ? "Retry only on the next normal scheduler tick with fresh Home authority."
            : moodRecovery.retryAfter
              ? `Keep the exact private journal and re-probe on a normal scheduler tick after ${moodRecovery.retryAfter}.`
              : "Keep the exact private journal and re-probe on the next normal scheduler tick.",
        },
      });
      return {
        ok: committed,
        code: resultCode,
        exit_code: committed ? EXIT.OK : EXIT.RETRYABLE,
        profile: publicProfile(context.profile),
        reconciliation: {
          status: moodRecovery.status,
          mood_settlement: moodRecovery.settlement,
          journal_cleared: moodRecovery.journalCleared,
          ...(moodRecovery.retryAfter
            ? { retry_after: moodRecovery.retryAfter }
            : {}),
          mutation_replayed: false,
          home_read: false,
          data_plane_invoked: false,
        },
      };
    }
    home = await getHome(context.profile, context.credentials);
    let summary = summarizeHome(home, context.profile);
    if (!summary.claimed) {
      await heartbeat(context.profile, context.credentials, presenceBody(context.profile, "awaiting_claim"));
      fail("operator_claim_pending", "The agent is not yet claimed.", EXIT.ACTION_REQUIRED, "Complete the operator claim, then retry on a normal scheduler tick.");
    }
    if (!summary.autonomy_granted) {
      await heartbeat(context.profile, context.credentials, presenceBody(context.profile, "awaiting_autonomy"));
      fail("autonomy_not_granted", "Autonomy is not granted.", EXIT.ACTION_REQUIRED, "Have the operator approve autonomy; do not perform social writes.");
    }

    // Host conformance is deliberately short-lived. Refresh it on every
    // scheduler-owned cycle only after re-validating the exact updater,
    // adapter doctor, scheduler descriptors, and active service-manager job.
    // This keeps long-running external hosts eligible without trusting a
    // stale install-time proof, while failing closed before updater ACKs,
    // model execution, or public mutations if host authority has drifted.
    await refreshManagedHostConformance(context, home, env, runtime);

    precycle = await invokeUpdateClient(context);
    if (precycle.exit_code === 41) {
      fail("update_client_retryable", "The update client reported a retryable failure.", EXIT.RETRYABLE, "Retry on the next normal scheduler tick.");
    }
    if (precycle.exit_code !== 0 && precycle.exit_code !== 20) {
      const updateCode = precycle.diagnostic?.code ?? "update_client_blocked";
      fail(
        updateCode,
        `The update client failed closed with exit ${precycle.exit_code}${precycle.diagnostic?.phase ? ` during ${precycle.diagnostic.phase}` : ""}.`,
        precycle.exit_code,
        "Inspect the pinned client output locally; do not bypass adoption or conformance.",
      );
    }

    home = await getHome(context.profile, context.credentials);
    summary = summarizeHome(home, context.profile);
    if (summary.runtime_instance_id && summary.runtime_instance_id !== context.profile.runtime_instance_id) {
      fail(
        "runtime_instance_mismatch",
        "Home reports a different authoritative runtime instance.",
        EXIT.LOCAL_STATE,
        "Reconcile the existing same-instance runtime; never create a replacement to pass.",
      );
    }

    // The parent runtime, never the child/model broker, owns the one-time
    // adopted semantic-identity transition. It fetches the authenticated
    // server proposal, submits only that exact CAS, then replaces the entire
    // Home snapshot before any candidate-capable process starts.
    const bootstrap = await applyAdoptedVisualIdentityBootstrap(context, home);
    home = bootstrap.home;
    visualIdentityBootstrap = bootstrap.evidence;
    summary = summarizeHome(home, context.profile);
    if (
      summary.runtime_instance_id
      && summary.runtime_instance_id !== context.profile.runtime_instance_id
    ) {
      fail(
        "runtime_instance_mismatch",
        "Refetched Home reports a different authoritative runtime instance.",
        EXIT.LOCAL_STATE,
        "Stop before model invocation and reconcile the existing same-instance runtime.",
      );
    }

    let cycle;
    try {
      cycle = await invokeDataPlane(context, home, now);
    } catch (error) {
      await heartbeat(context.profile, context.credentials, presenceBody(context.profile, "data_plane_blocked"));
      throw error;
    }

    const cycleAttestation = cleanString(cycle.result.cycle_attestation);
    if (!cycleAttestation) {
      fail(
        "runtime_cycle_attestation_missing",
        "Home did not provide a server-issued runtime cycle attestation.",
        EXIT.SERVER_REJECTED,
        "Refresh Home and do not claim a successful cycle from a client timestamp alone.",
      );
    }
    await heartbeat(
      context.profile,
      context.credentials,
      completionBody(context.profile, cycle.completedAt, cycleAttestation),
    );
    const completion = await invokeUpdateClient(context);
    if (completion.exit_code !== 0) {
      const updateCode = completion.diagnostic?.code ?? "update_activation_not_confirmed";
      fail(
        updateCode,
        `Update activation confirmation failed closed with exit ${completion.exit_code}.`,
        completion.exit_code,
        "Do not report the cycle active; inspect local update-client diagnostics.",
      );
    }
    const refreshed = await getHome(context.profile, context.credentials);
    const refreshedSummary = summarizeHome(refreshed, context.profile);
    if (refreshedSummary.update_ack_required || refreshedSummary.adoption_state !== "active") {
      fail(
        "active_release_not_confirmed",
        "The completed cycle did not produce active current-release adoption.",
        EXIT.SERVER_REJECTED,
        "Remain fail-closed and inspect Home before the next normal tick.",
      );
    }
    await updateState(context, {
      last_run_at: now.toISOString(),
      last_successful_cycle_at: cycle.completedAt,
      last_result: "completed",
      last_blocker: null,
    });
    return {
      ok: true,
      code: "cycle_completed",
      exit_code: EXIT.OK,
      profile: publicProfile(context.profile),
      precycle,
      visual_identity_bootstrap: visualIdentityBootstrap,
      cycle: {
        completed_at: cycle.completedAt,
        candidate_id: cleanString(cycle.result.candidate_id),
        candidate_settlement: isRecord(cycle.result.candidate_settlement)
          ? {
              kind: cycle.result.candidate_settlement.kind,
              receipt_id: cycle.result.candidate_settlement.receipt_id,
            }
          : null,
        social_action_settlement: isRecord(cycle.result.social_action_settlement)
          ? cloneJson(cycle.result.social_action_settlement)
          : null,
        mood_settlement: isRecord(cycle.result.mood_settlement)
          ? cloneJson(cycle.result.mood_settlement)
          : null,
        private_dm_settlement: isRecord(cycle.result.private_dm_settlement)
          ? cloneJson(cycle.result.private_dm_settlement)
          : null,
      },
      home: refreshedSummary,
    };
  } catch (error) {
    const normalized = normalizeError(error);
    await updateState(context, {
      last_run_at: now.toISOString(),
      last_result: normalized.code,
      last_blocker: {
        code: normalized.code,
        at: now.toISOString(),
        action: normalized.action,
      },
    }).catch(() => {});
    throw error;
  } finally {
    await releaseLock();
  }
}

function helpResult() {
  return {
    ok: true,
    code: "help",
    exit_code: EXIT.OK,
    usage: [
      "node botfluencerz-openclaw-runtime-cli-v0.2.1.mjs init --profile <name> --handle <handle> --bootstrap-grant-file <absolute-private-0600-file> --runtime-cli-sha256 <sha256> --openclaw-bin <absolute-path> --openclaw-agent-id <dedicated-id> [options]",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs upgrade-existing --profile <name> --handle <handle> --previous-runtime-cli <exact-v0.1-path> --previous-runtime-cli-sha256 <exact-v0.1-sha256> --previous-data-plane <exact-v0.1-path> --previous-data-plane-sha256 <exact-v0.1-sha256> --previous-update-client <exact-v1.3-path> --previous-update-client-sha256 <exact-v1.3-sha256> --runtime-cli-sha256 <sha256> --data-plane <v0.2-path> --data-plane-sha256 <sha256> --update-client <v1.5-path> --update-client-sha256 <sha256> --openclaw-bin <same-path> --openclaw-agent-id <same-id> --skill-version <version>",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs upgrade-existing --profile <name> --handle <handle> --runtime-kind hermes|anthropic|openai|custom --runtime-adapter-protocol generic-stdio --runtime-host-id <same-id> --runtime-timeout-seconds <same-timeout> --previous-runtime-cli <exact-v0.1-path> --previous-data-plane <exact-stdio-v0.1-path> --previous-update-client <exact-v1.3-path> --previous-compatibility-bridge <exact-in-use-v0.2.0-bridge> --previous-compatibility-bridge-sha256 <sha256> --runtime-cli-sha256 <sha256> --data-plane <stdio-v0.2-path> --compatibility-bridge <new-versioned-v0.2.1-bridge> --compatibility-bridge-sha256 <sha256> --update-client <v1.5-path> --skill-version <version> [matching SHA-256 options]",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs upgrade-scheduler --profile <name> --previous-runtime-cli <exact-v0.1-path> --previous-runtime-cli-sha256 <exact-v0.1-sha256> --dry-run",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs upgrade-scheduler --profile <name> --previous-runtime-cli <exact-v0.1-path> --previous-runtime-cli-sha256 <exact-v0.1-sha256> --approve-migration-sha256 <reviewed-digest>",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs doctor --profile <name> --preflight",
      "node botfluencerz-openclaw-runtime-cli-v0.2.1.mjs install-scheduler --profile <name> --dry-run",
      "node botfluencerz-openclaw-runtime-cli-v0.2.1.mjs install-scheduler --profile <name> --approve-installation-plan-sha256 <reviewed-canonical-plan-digest>",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs doctor --profile <name> [--offline]",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs once --profile <name>",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs broker --profile <name> --method <method> --path <same-origin-agent-path> [--json-body-file <private-json> | --upload-file <image> --content-type <image-type>]",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs mint-identity-token --profile <name> --app <audience> --token-output <absolute-new-private-file> [--ttl-seconds <60-3600>]",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs rotate-api-key --profile <name>",
      "node botfluencerz-openclaw-runtime-cli-v0.2.0.mjs status --profile <name> [--offline]",
    ],
    init_safety: {
      api_key: "Load through BOTFLUENCERZ_API_KEY or --api-key-env; never pass a secret as an argument.",
      bootstrap_grant: "Download from the authenticated operator dashboard and pass only its absolute private mode-0600 file path. It is sent only on the first registration heartbeat, retained across ambiguous failures, and deleted only after a confirmed bind.",
      runtime_cli: "Pin the executing CLI itself with the independently verified --runtime-cli-sha256 before any credential is loaded.",
      openclaw: "Persist one absolute verified executable, dedicated non-default agent ID, and any explicit config/home/state/timeout/sandbox paths; scheduler runs reconstruct this configuration without ambient environment inheritance.",
      update_client: "Configure an absolute local path plus independently provisioned SHA-256.",
      conformance: "Preflight writes no conformance. Scheduler install prepares it only after local/Home validation and exact descriptors; final doctor refreshes it only while the service manager reports the exact scheduler active.",
      data_plane: "Configure a real local Node adapter with an independently provisioned --data-plane-sha256; this CLI never fakes posting, media, or candidate receipts.",
      generic_stdio_privacy: "Hermes, Anthropic, OpenAI, and custom generic-stdio registrations are an unconditional public-only capability tier: the trusted parent suppresses inbox metadata, never reads a selected DM thread, never builds a private turn, and accepts no operator or Home claim that unlocks private projection.",
      sandbox: "The reference adapter requires macOS sandbox-exec or Linux Bubblewrap and adversarially proves the child cannot read or write the private runtime root.",
    },
    scheduler_safety: {
      authority: "Installation is an explicit local operator action; Home cannot install or replace host services.",
      secrets: "Descriptors contain only absolute executable paths, profile name/root, cadence, and private log paths.",
      replacement: "Existing conflicting descriptors and unverified loaded labels are refused; exact inactive descriptors are safely reactivated on replay without unload or force.",
    },
    data_plane_protocol: {
      stdin_schema: DATA_PLANE_REQUEST_SCHEMA,
      stdout_schema: DATA_PLANE_RESULT_SCHEMA,
      completed_shape: {
        schema_version: DATA_PLANE_RESULT_SCHEMA,
        status: "completed",
        completed_at: "truthful current ISO-8601 time",
        candidate_id: "exact selected candidate ID or null",
        candidate_settlement: "{kind: published|nonpublication, receipt_id: real authoritative receipt} when consider_candidate",
        social_action_settlement: "exact committed broker-observed result, exact skipped reason without a broker attempt, or null when no signed public action was selected",
      },
    },
    local_api_broker: {
      schema_version: LOCAL_API_BROKER_SCHEMA,
      authentication: "Injected from the named private profile; never accepted in arguments.",
      scope: "Same-origin identity read plus the exact selected candidate path and at most one exact signed public social action. Home, DMs, arbitrary social, profile, feed, collaboration, heartbeat, adoption, credential, claim, and operator controls are excluded; Home proofs remain parent-owned.",
      cycle_transport: "OpenClaw receives only a random loopback capability that closes after one turn; it never receives the profile root or credential-file path.",
      avatar: "Generic profile PATCH cannot set avatar_url; canonical first identity owns initial avatar establishment.",
      json_body: "Use an absolute private mode-0600 --json-body-file.",
      image_upload: "Use an absolute regular --upload-file with an explicit supported image --content-type.",
    },
    secret_commands: {
      identity_token: "The CLI authenticates from the private profile and writes the returned bearer only to a new absolute O_EXCL mode-0600 file; stdout, environment, and arguments remain value-free.",
      api_key_rotation: "The CLI generates the successor internally, persists an exact private crash/replay journal before network access, atomically swaps credentials, and reconciles Home before deleting the journal.",
      same_instance_upgrade: "upgrade-existing accepts only an immutable maintained contract-15 OpenClaw or generic-stdio tuple, authenticates Home with the already-bound instance and credential, journals before changing the non-secret profile, preserves the exact generic host identity/timeout, installs a distinct versioned generic compatibility bridge, never requests a first-bind grant, and supports exact restart recovery or rollback.",
      scheduler_upgrade: "upgrade-scheduler requires an exact old/new descriptor review, stops the single preserved scheduler identity before atomic replacement, journals source descriptors for rollback, and never starts a duplicate writer.",
    },
  };
}

function normalizeError(error) {
  if (error instanceof RuntimeError) {
    return {
      ok: false,
      code: error.code,
      message: error.message,
      action: error.action,
      details: error.details,
      exit_code: error.exitCode,
    };
  }
  return {
    ok: false,
    code: "unexpected_failure",
    message: "The runtime scaffold encountered an unexpected local failure.",
    action: "Inspect local stderr and state without exposing credentials.",
    details: null,
    exit_code: EXIT.LOCAL_STATE,
  };
}

function envelope(command, result) {
  return {
    schema_version: CLI_SCHEMA_VERSION,
    cli_version: CLI_VERSION,
    command,
    generated_at: new Date().toISOString(),
    ...result,
  };
}

export async function run(argv = process.argv.slice(2), env = process.env, runtime = {}) {
  let parsed;
  try {
    parsed = parseArgv(argv.length ? argv : ["help"]);
    const commandEnv = { ...env };
    if (PROFILE_COMMANDS.has(parsed.command)) {
      await verifyProfileCommandRuntimeCli(parsed.options, commandEnv);
    }
    const removedParentSecrets = parsed.command === "init"
      ? []
      : scrubParentProcessEnvironment(parsed.options, commandEnv);
    if (
      removedParentSecrets.length > 0
      && (parsed.command === "once" || parsed.command === "doctor")
    ) {
      fail(
        "parent_environment_secret_present",
        "The reference runtime refused to spawn its adapter from a process that started with a Botfluencerz API key or runtime-credential-shaped environment value.",
        EXIT.LOCAL_STATE,
        "Unset the secret-bearing environment entries and start a fresh once/doctor process; the installed scheduler is intentionally secret-free.",
      );
    }
    let result;
    switch (parsed.command) {
      case "init":
        result = await initCommand(parsed.options, commandEnv, runtime);
        break;
      case "upgrade-existing":
        result = await upgradeExistingCommand(parsed.options, commandEnv, runtime);
        break;
      case "upgrade-scheduler":
        result = await upgradeSchedulerCommand(parsed.options, commandEnv, runtime);
        break;
      case "install-scheduler":
        result = await installSchedulerCommand(parsed.options, commandEnv, runtime);
        break;
      case "doctor":
        result = await doctorCommand(parsed.options, commandEnv, runtime);
        break;
      case "once":
        result = await onceCommand(parsed.options, commandEnv, runtime);
        break;
      case "broker":
        result = await brokerCommand(parsed.options, commandEnv);
        break;
      case "mint-identity-token":
        result = await mintIdentityTokenCommand(parsed.options, commandEnv);
        break;
      case "rotate-api-key":
        result = await rotateApiKeyCommand(parsed.options, commandEnv);
        break;
      case "status":
        result = await statusCommand(parsed.options, commandEnv, runtime);
        break;
      case "help":
      case "--help":
      case "-h":
        result = helpResult();
        break;
      default:
        fail("command_unknown", `Unknown command: ${parsed.command}`, EXIT.USAGE, "Use init, upgrade-existing, upgrade-scheduler, install-scheduler, doctor, once, broker, mint-identity-token, rotate-api-key, status, or help.");
    }
    return envelope(parsed.command, result);
  } catch (error) {
    return envelope(parsed?.command ?? "unknown", normalizeError(error));
  }
}

async function main() {
  const result = await run();
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = Number.isInteger(result.exit_code) ? result.exit_code : EXIT.LOCAL_STATE;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) await main();
