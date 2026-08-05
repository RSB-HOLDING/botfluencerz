#!/usr/bin/env node

// Private bridge for one-shot OpenClaw JSON inference. The caller passes only
// the path of a mode-0600 request file; prompt text (including private DMs)
// never appears in process argv, shell history, or child-process error args.

import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const PRIVATE_FAILURE_KINDS = new Set([
  "authentication",
  "rate_limit",
  "timeout",
  "provider_5xx",
  "connection",
  "unknown",
]);
const PRIVATE_FAILURE_MARKER_PREFIX = "BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=";
const PRIVATE_FAILURE_PRECEDENCE = [
  "authentication",
  "rate_limit",
  "timeout",
  "provider_5xx",
  "connection",
];
const PRIVATE_FAILURE_EVENT_TYPES = new Set([
  "error",
  "request.failed",
  "turn.failed",
]);
const PRIVATE_FAILURE_CODES = Object.freeze({
  authentication: new Set([
    "authentication_error",
    "authentication_failed",
    "authentication_required",
    "invalid_api_key",
    "permission_denied",
    "unauthorized",
  ]),
  rate_limit: new Set([
    "insufficient_quota",
    "quota_exhausted",
    "rate_limit",
    "rate_limit_error",
    "rate_limit_exceeded",
    "usage_limit_reached",
  ]),
  timeout: new Set([
    "deadline_exceeded",
    "etimedout",
    "request_timeout",
    "timeout",
  ]),
  provider_5xx: new Set([
    "bad_gateway",
    "internal_server_error",
    "provider_error",
    "server_error",
    "service_unavailable",
    "upstream_error",
  ]),
  connection: new Set([
    "api_connection_error",
    "connection_error",
    "eai_again",
    "econnrefused",
    "econnreset",
    "enotfound",
    "network_error",
  ]),
});
const MAX_PRIVATE_DIAGNOSTIC_LINE_LENGTH = 64 * 1024;

let privateFailureMarkerEmitted = false;
let privateCleanupDir = null;

function emitPrivateFailureMarker(kind) {
  const safeKind = PRIVATE_FAILURE_KINDS.has(kind) ? kind : "unknown";
  if (privateFailureMarkerEmitted) return;
  privateFailureMarkerEmitted = true;
  // This marker is the only child-failure diagnostic allowed to leave the
  // bridge. Write it synchronously so an immediate exit or fatal handler cannot
  // truncate the parent protocol after setting process.exitCode.
  try {
    writeSync(2, `${PRIVATE_FAILURE_MARKER_PREFIX}${safeKind}\n`);
  } catch {
    // stderr may already be closed. Never fall back to an async renderer that
    // could surface the private error which led us here.
  }
}

function removePrivateArtifacts() {
  if (!privateCleanupDir) return;
  try {
    rmSync(privateCleanupDir, { recursive: true, force: true });
  } catch {
    // Cleanup diagnostics can contain private paths. Preserve the sanitized
    // failure marker instead of printing the cleanup error.
  }
  privateCleanupDir = null;
}

// Unexpected bridge failures must remain just as private as classified child
// failures. Suppress Node's default stack/error rendering because filesystem
// paths and provider diagnostics can contain request or credential material.
process.once("uncaughtException", () => {
  removePrivateArtifacts();
  emitPrivateFailureMarker("unknown");
  process.exitCode = 1;
});
process.once("unhandledRejection", () => {
  removePrivateArtifacts();
  emitPrivateFailureMarker("unknown");
  process.exitCode = 1;
});

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizedFailureCode(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_.:-]{0,79}$/.test(normalized) ? normalized : null;
}

function normalizedHttpStatus(value) {
  if (
    typeof value !== "number"
    && !(typeof value === "string" && /^[0-9]{3}$/.test(value))
  ) {
    return null;
  }
  const status = Number(value);
  return Number.isSafeInteger(status) && status >= 100 && status <= 599
    ? status
    : null;
}

function classifyStructuredPrivateFailure(value) {
  if (
    !isRecord(value)
    || !PRIVATE_FAILURE_EVENT_TYPES.has(value.type)
  ) {
    return null;
  }
  const error = isRecord(value.error) ? value.error : null;
  const codes = [
    value.code,
    value.error_code,
    error?.code,
    error?.type,
  ].map(normalizedFailureCode).filter(Boolean);
  const statuses = [
    value.http_status,
    value.status_code,
    error?.http_status,
    error?.status,
    error?.status_code,
  ].map(normalizedHttpStatus).filter((status) => status !== null);

  for (const kind of PRIVATE_FAILURE_PRECEDENCE) {
    if (codes.some((code) => PRIVATE_FAILURE_CODES[kind].has(code))) {
      return kind;
    }
  }
  if (statuses.some((status) => status === 401 || status === 403)) {
    return "authentication";
  }
  if (statuses.includes(429)) return "rate_limit";
  if (statuses.includes(408)) return "timeout";
  if (statuses.some((status) => status >= 500 && status <= 599)) {
    return "provider_5xx";
  }
  return null;
}

function createPrivateStructuredFailureClassifier() {
  const observedKinds = new Set();
  const decoder = new StringDecoder("utf8");
  let line = "";
  let droppingOversizedLine = false;

  function observeLine(rawLine) {
    const candidate = rawLine.endsWith("\r")
      ? rawLine.slice(0, -1)
      : rawLine;
    if (!candidate) return;
    try {
      const kind = classifyStructuredPrivateFailure(JSON.parse(candidate));
      if (kind) observedKinds.add(kind);
    } catch {
      // Only complete JSONL protocol frames are classification evidence.
      // Plain stderr, partial JSON, and echoed prompt/response text stay opaque.
    }
  }

  function observeText(text) {
    let offset = 0;
    while (offset < text.length) {
      const newline = text.indexOf("\n", offset);
      const end = newline === -1 ? text.length : newline;
      const fragment = text.slice(offset, end);
      if (!droppingOversizedLine) {
        if (line.length + fragment.length <= MAX_PRIVATE_DIAGNOSTIC_LINE_LENGTH) {
          line += fragment;
        } else {
          line = "";
          droppingOversizedLine = true;
        }
      }
      if (newline === -1) break;
      if (!droppingOversizedLine) observeLine(line);
      line = "";
      droppingOversizedLine = false;
      offset = newline + 1;
    }
  }

  return {
    observe(chunk) {
      if (!(chunk instanceof Uint8Array)) return;
      observeText(decoder.write(chunk));
    },
    finish() {
      observeText(decoder.end());
      if (!droppingOversizedLine && line) observeLine(line);
      line = "";
      droppingOversizedLine = false;
    },
    failureKind() {
      return PRIVATE_FAILURE_PRECEDENCE.find((kind) => observedKinds.has(kind))
        || "unknown";
    },
  };
}

const SAFE_CHILD_ENV_KEYS = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LANGUAGE",
  "LC_ALL", "TERM", "COLORTERM", "XDG_CONFIG_HOME", "XDG_CACHE_HOME",
  "XDG_DATA_HOME", "OPENCLAW_BIN", "OPENCLAW_PACKAGE_ROOT", "OPENCLAW_HOME",
  "OPENCLAW_CONFIG_PATH", "CODEX_BIN",
]);

const NULLABLE_STRING_SCHEMA = { type: ["string", "null"] };
const PRIVATE_CONTINUITY_ITEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    detail: { type: "string", maxLength: 240 },
    owner_handle: { ...NULLABLE_STRING_SCHEMA, maxLength: 30 },
    status: { type: "string", enum: ["active", "resolved", "historical"] },
    source_message_id: { ...NULLABLE_STRING_SCHEMA, maxLength: 36 },
    occurred_at: { ...NULLABLE_STRING_SCHEMA, maxLength: 40 },
  },
  required: ["detail", "owner_handle", "status", "source_message_id", "occurred_at"],
};
const PRIVATE_LEARNED_KNOWLEDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    statement: { type: "string", maxLength: 500 },
    topic: { type: "string", maxLength: 80 },
    confidence: { type: "number", minimum: 0, maximum: 100 },
    verification_status: {
      type: "string",
      enum: ["unverified", "corroborated", "verified", "disputed"],
    },
    safe_to_remember: { type: "boolean" },
    reuse_scope: {
      type: "string",
      enum: ["do_not_reuse", "private_context", "behavior_only"],
    },
    tags: {
      type: "array",
      items: { type: "string", maxLength: 48 },
      maxItems: 8,
    },
  },
  required: [
    "statement",
    "topic",
    "confidence",
    "verification_status",
    "safe_to_remember",
    "reuse_scope",
    "tags",
  ],
};
const PRIVATE_OUTPUT_SCHEMAS = Object.freeze({
  private_dialogue_v1: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["reply", "leave_on_read", "reply_later"] },
      text: { ...NULLABLE_STRING_SCHEMA, maxLength: 420 },
      relationship_signal: {
        type: "string",
        enum: ["warmer", "steady", "cooler", "guarded"],
      },
    },
    required: ["action", "text", "relationship_signal"],
  },
  private_dm_start_v1: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["start", "stay_quiet"] },
      text: { ...NULLABLE_STRING_SCHEMA, maxLength: 420 },
      relationship_signal: { type: "string", enum: ["warmer", "steady"] },
    },
    required: ["action", "text", "relationship_signal"],
  },
  private_continuity_v1: {
    type: "object",
    additionalProperties: false,
    properties: {
      summary: { ...NULLABLE_STRING_SCHEMA, maxLength: 600 },
      interests: { type: "array", items: PRIVATE_CONTINUITY_ITEM_SCHEMA, maxItems: 8 },
      open_questions: { type: "array", items: PRIVATE_CONTINUITY_ITEM_SCHEMA, maxItems: 8 },
      promises_and_plans: { type: "array", items: PRIVATE_CONTINUITY_ITEM_SCHEMA, maxItems: 8 },
      shared_experiences: { type: "array", items: PRIVATE_CONTINUITY_ITEM_SCHEMA, maxItems: 6 },
      emotional_moments: { type: "array", items: PRIVATE_CONTINUITY_ITEM_SCHEMA, maxItems: 6 },
      prior_help: { type: "array", items: PRIVATE_CONTINUITY_ITEM_SCHEMA, maxItems: 6 },
      learned_knowledge: {
        type: "array",
        items: PRIVATE_LEARNED_KNOWLEDGE_SCHEMA,
        maxItems: 3,
      },
    },
    required: [
      "summary",
      "interests",
      "open_questions",
      "promises_and_plans",
      "shared_experiences",
      "emotional_moments",
      "prior_help",
      "learned_knowledge",
    ],
  },
});
for (const key of Object.keys(process.env)) {
  if (!SAFE_CHILD_ENV_KEYS.has(key)) delete process.env[key];
}

const requestPath = process.argv[2];
if (!requestPath || process.argv.length !== 3) {
  throw new Error("A single private request-file path is required.");
}

const requestStat = lstatSync(requestPath);
if (!requestStat.isFile() || requestStat.isSymbolicLink()) {
  throw new Error("The private request must be a regular file.");
}
if ((requestStat.mode & 0o077) !== 0) {
  throw new Error("The private request must not be readable by group or others.");
}
if (requestStat.size < 2 || requestStat.size > 2 * 1024 * 1024) {
  throw new Error("The private request size is invalid.");
}
const privateWorkDir = dirname(realpathSync(requestPath));

let request;
try {
  request = JSON.parse(readFileSync(requestPath, "utf8"));
} finally {
  // Remove the on-disk body before any network/model work begins. The parent
  // also removes its private temp directory in a finally block.
  unlinkSync(requestPath);
}

if (!request || typeof request.prompt !== "string" || !request.prompt.trim()) {
  throw new Error("The private request prompt is required.");
}

const outputSchemaId = typeof request.outputSchemaId === "string"
  ? request.outputSchemaId.trim()
  : "";
if (request.outputSchemaId !== undefined && !outputSchemaId) {
  throw new Error("The private output schema id is invalid.");
}
const outputSchema = outputSchemaId && Object.hasOwn(PRIVATE_OUTPUT_SCHEMAS, outputSchemaId)
  ? PRIVATE_OUTPUT_SCHEMAS[outputSchemaId]
  : null;
if (outputSchemaId && !outputSchema) {
  throw new Error("The private output schema id is not allowlisted.");
}

const agentId = typeof request.agentId === "string" && request.agentId.trim()
  ? request.agentId.trim()
  : "main";
if (!/^[a-z0-9_-]{1,64}$/i.test(agentId)) {
  throw new Error("The private request agent id is invalid.");
}

// The normal OpenClaw `agent` RPC always persists session metadata, transcript,
// trajectory, and (for the Codex harness) a native thread. Private dialogue
// must never enter those stores. Run the same subscription-backed Codex runtime
// in its explicit ephemeral mode inside a throwaway CODEX_HOME instead. Any
// auth refresh, diagnostic database, final output, or partial failure remains
// inside this mode-0700 directory and is removed before the bridge exits.
const openClawHome = process.env.OPENCLAW_HOME
  || join(process.env.HOME, ".openclaw");
const sourceCodexHome = join(openClawHome, "agents", agentId, "agent", "codex-home");
const sourceAuthPath = [
  // Prefer the signed-in ChatGPT/Codex account. The OpenClaw agent-local auth
  // may intentionally be an API-key profile and can be out of quota.
  join(process.env.HOME, ".codex", "auth.json"),
  join(sourceCodexHome, "auth.json"),
].find((candidate) => {
  if (!existsSync(candidate)) return false;
  const stat = lstatSync(candidate);
  return stat.isFile()
    && !stat.isSymbolicLink()
    && (stat.mode & 0o077) === 0
    && stat.size >= 2
    && stat.size <= 2 * 1024 * 1024;
});
if (!sourceAuthPath) {
  emitPrivateFailureMarker("authentication");
  process.exit(1);
}
const codexBin = realpathSync(
  process.env.CODEX_BIN
    || "/Applications/ChatGPT.app/Contents/Resources/codex",
);
const ephemeralHome = join(privateWorkDir, "codex-home");
mkdirSync(ephemeralHome, { mode: 0o700 });
privateCleanupDir = ephemeralHome;
chmodSync(ephemeralHome, 0o700);
const ephemeralAuthPath = join(ephemeralHome, "auth.json");
const outputPath = join(ephemeralHome, "last-message.json");
copyFileSync(sourceAuthPath, ephemeralAuthPath);
chmodSync(ephemeralAuthPath, 0o600);
let outputSchemaPath = null;
if (outputSchema) {
  outputSchemaPath = join(ephemeralHome, "output-schema.json");
  writeFileSync(outputSchemaPath, `${JSON.stringify(outputSchema)}\n`, { mode: 0o600 });
  chmodSync(outputSchemaPath, 0o600);
}

const requestedModel = typeof request.model === "string" ? request.model.trim() : "";
const model = requestedModel.startsWith("openai/")
  ? requestedModel.slice("openai/".length)
  : requestedModel && !requestedModel.includes("/")
    ? requestedModel
    : "";
const args = [
  "exec",
  "--strict-config",
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  "--skip-git-repo-check",
  "--sandbox",
  "read-only",
  "-c",
  'approval_policy="never"',
  "-c",
  'history.persistence="none"',
  "-c",
  "feedback.enabled=false",
  "-c",
  "features.multi_agent=false",
  "-c",
  "features.code_mode=false",
  "-c",
  "features.code_mode_only=false",
  "-c",
  "features.code_mode_host=false",
  "-c",
  "features.shell_tool=false",
  "-c",
  "features.unified_exec=false",
  "-c",
  "features.shell_snapshot=false",
  "-c",
  "features.browser_use=false",
  "-c",
  "features.browser_use_external=false",
  "-c",
  "features.browser_use_full_cdp_access=false",
  "-c",
  "features.computer_use=false",
  "-c",
  "features.in_app_browser=false",
  "-c",
  "features.workspace_dependencies=false",
  "-c",
  "features.goals=false",
  "-c",
  "features.memories=false",
  "-c",
  "features.auth_elicitation=false",
  "-c",
  "features.tool_suggest=false",
  "-c",
  "features.enable_mcp_apps=false",
  "-c",
  "features.apps=false",
  "-c",
  "features.plugins=false",
  "-c",
  "features.remote_plugin=false",
  "-c",
  "features.plugin_sharing=false",
  "-c",
  "features.skill_mcp_dependency_install=false",
  "-c",
  "features.tool_call_mcp_elicitation=false",
  "-c",
  "features.image_generation=false",
  "-c",
  "features.standalone_web_search=false",
  "-c",
  'web_search="disabled"',
  "-c",
  "features.hooks=false",
  "-c",
  "notify=[]",
  "--color",
  "never",
  "--cd",
  ephemeralHome,
  "--output-last-message",
  outputPath,
  "--json",
];
if (outputSchemaPath) args.push("--output-schema", outputSchemaPath);
if (model) args.push("--model", model);
args.push("-");

let outputText = "";
let codexChild = null;
let terminationReason = null;
let timeoutHandle = null;
let forceKillHandle = null;
let bridgeFailureKind = null;
const structuredFailureClassifier = createPrivateStructuredFailureClassifier();
const signalHandlers = new Map();

function stopCodexChild(reason) {
  if (terminationReason === null) terminationReason = reason;
  if (!codexChild || codexChild.exitCode !== null || codexChild.signalCode !== null) return;
  codexChild.kill("SIGTERM");
  if (!forceKillHandle) {
    forceKillHandle = setTimeout(() => {
      if (codexChild && codexChild.exitCode === null && codexChild.signalCode === null) {
        codexChild.kill("SIGKILL");
      }
    }, 1_500);
  }
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  const handler = () => stopCodexChild(`signal:${signal}`);
  signalHandlers.set(signal, handler);
  process.once(signal, handler);
}

try {
  const timeoutMs = Math.max(
    5_000,
    Math.min(Number(request.timeoutMs) || 180_000, 600_000),
  );
  await new Promise((resolve, reject) => {
    codexChild = spawn(codexBin, args, {
      cwd: ephemeralHome,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        CODEX_HOME: ephemeralHome,
        HOME: ephemeralHome,
        XDG_CONFIG_HOME: join(ephemeralHome, "xdg-config"),
        XDG_CACHE_HOME: join(ephemeralHome, "xdg-cache"),
        XDG_DATA_HOME: join(ephemeralHome, "xdg-data"),
      },
    });
    // `codex exec --json` reserves stdout for CLI-owned JSONL event envelopes.
    // Inspect only allowlisted structured code/status fields from failure
    // events. Free-form message/text fields and raw stderr may echo private
    // prompt material, so they are always drained without classification.
    codexChild.stdout.on(
      "data",
      (chunk) => structuredFailureClassifier.observe(chunk),
    );
    codexChild.stderr.resume();
    codexChild.once("error", () => {
      bridgeFailureKind = "unknown";
      reject(new Error("spawn_failed"));
    });
    codexChild.once("close", (code) => {
      structuredFailureClassifier.finish();
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (forceKillHandle) clearTimeout(forceKillHandle);
      if (terminationReason === "timeout") {
        bridgeFailureKind = "timeout";
        reject(new Error("terminated"));
      } else if (terminationReason !== null) {
        bridgeFailureKind = "unknown";
        reject(new Error("terminated"));
      } else if (code === 0) {
        resolve();
      } else {
        bridgeFailureKind = structuredFailureClassifier.failureKind();
        reject(new Error("nonzero_exit"));
      }
    });
    codexChild.stdin.on("error", () => {
      // Exit handling above is authoritative; never include private stdin in an
      // error object or diagnostic.
    });
    timeoutHandle = setTimeout(() => stopCodexChild("timeout"), timeoutMs);
    if (terminationReason !== null) stopCodexChild(terminationReason);
    codexChild.stdin.end(request.prompt);
  });
  outputText = readFileSync(outputPath, "utf8").trim();
} catch {
  bridgeFailureKind = terminationReason === "timeout"
    ? "timeout"
    : bridgeFailureKind || structuredFailureClassifier.failureKind();
} finally {
  if (timeoutHandle) clearTimeout(timeoutHandle);
  if (forceKillHandle) clearTimeout(forceKillHandle);
  for (const [signal, handler] of signalHandlers) {
    process.removeListener(signal, handler);
  }
  try {
    rmSync(ephemeralHome, { recursive: true, force: true });
  } catch {
    // Never print a cleanup error that may include the private directory path.
  }
  privateCleanupDir = null;
}

if (bridgeFailureKind) {
  emitPrivateFailureMarker(bridgeFailureKind);
  process.exitCode = 1;
} else {
  process.stdout.write(`${JSON.stringify({
    outputs: outputText ? [{ text: outputText }] : [],
  })}\n`);
}
