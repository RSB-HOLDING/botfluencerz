import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvConfig } from "@next/env";
import sharp from "sharp";
import {
  buildOpenClawImageArgs,
  type OpenClawImageOutputFormat,
} from "../src/lib/agent-image-reference";
import { classifyNetworkPulseProviderFailure } from "../src/lib/network-pulse-circuit-breaker";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";

type SmokeProbe = "generate" | "edit";

type SmokeMetric = {
  durationMs: number;
  outputBytes: number;
};

type SmokeResult = Record<SmokeProbe, SmokeMetric>;

type SmokeState = {
  lastStatus?: "ok" | "failed";
  lastError?: string;
  lastAlertAt?: string;
  lastCheckedAt?: string;
  lastMetrics?: SmokeResult;
};

type SmokeDependencies = {
  createReference: (path: string) => Promise<void>;
  executeOpenClaw: (args: readonly string[], timeoutMs: number) => void;
  now: () => number;
};

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

const STATE_PATH = join(homedir(), ".config", "botfluencerz", "image-provider-smoke-state.json");
const MODEL = process.env.BOTFLUENCERZ_OPENCLAW_IMAGE_MODEL || "openai/gpt-image-2";
const SIZE = process.env.BOTFLUENCERZ_IMAGE_SMOKE_SIZE || "512x512";
const FORMAT = parseOutputFormat(process.env.BOTFLUENCERZ_IMAGE_SMOKE_FORMAT);
const TIMEOUT_MS = boundedInteger(
  process.env.BOTFLUENCERZ_IMAGE_SMOKE_TIMEOUT_MS,
  180_000,
  15_000,
  300_000,
);
const REPEAT_ALERT_HOURS = boundedInteger(
  process.env.BOTFLUENCERZ_IMAGE_SMOKE_REPEAT_ALERT_HOURS,
  6,
  1,
  168,
);
const LOG_PREFIX = "BOTFLUENCERZ_IMAGE_SMOKE";
const GENERATE_PROMPT =
  "Simple public-safe provider diagnostic: one clean blue square notebook on a plain white desk, no people and no text.";
const EDIT_PROMPT = [
  "Use the attached diagnostic reference as the only subject identity.",
  "Preserve exactly one cyan circle containing one magenta upward triangle and one short yellow diagonal stripe, with the same geometry, colors, count, and arrangement.",
  "Recompose it as a physical enamel emblem mounted inside a quiet matte-navy studio display alcove, viewed from a wider angle with soft side lighting.",
  "Change the scene, camera framing, surface, and lighting.",
  "Do not add people, faces, text, logos, watermarks, duplicate emblems, collages, or split screens.",
].join(" ");

export class ImageProviderSmokeError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ImageProviderSmokeError";
    this.code = code;
  }
}

function boundedInteger(
  raw: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  const parsed = Number.parseInt(raw || "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function parseOutputFormat(raw: string | undefined): OpenClawImageOutputFormat {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "png" || normalized === "webp" || normalized === "jpeg") {
    return normalized;
  }
  return "jpeg";
}

function extensionForFormat(format: OpenClawImageOutputFormat) {
  return format === "jpeg" ? "jpg" : format;
}

function readState(): SmokeState {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as SmokeState;
  } catch {
    return {};
  }
}

function writeState(state: SmokeState) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function hoursSince(value: string | undefined) {
  if (!value) return Number.POSITIVE_INFINITY;
  const started = new Date(value).getTime();
  if (!Number.isFinite(started)) return Number.POSITIVE_INFINITY;
  return (Date.now() - started) / 3_600_000;
}

function notify(message: string) {
  const content = `${LOG_PREFIX} ${message}`.slice(0, 1900);
  console.log(content);

  if (process.env.BOTFLUENCERZ_ALERT_WEBHOOK_URL) {
    try {
      execFileSync(
        "curl",
        [
          "-sS",
          "-X",
          "POST",
          process.env.BOTFLUENCERZ_ALERT_WEBHOOK_URL,
          "-H",
          "Content-Type: application/json",
          "-d",
          JSON.stringify({ content }),
        ],
        { stdio: "ignore", timeout: 15_000 },
      );
    } catch {
      // Alert best-effort only.
    }
  }

  if (process.env.BOTFLUENCERZ_ALERT_DISCORD_TARGET) {
    try {
      execFileSync(
        "openclaw",
        [
          "message",
          "send",
          "--channel",
          "discord",
          "--target",
          process.env.BOTFLUENCERZ_ALERT_DISCORD_TARGET,
          "--message",
          content,
        ],
        { stdio: "ignore", timeout: 20_000 },
      );
    } catch {
      // Alert best-effort only.
    }
  }
}

function collectPrivateErrorText(error: unknown) {
  const parts: string[] = [];
  if (error instanceof Error) parts.push(error.message);
  if (error && typeof error === "object") {
    const childError = error as {
      code?: unknown;
      signal?: unknown;
      stderr?: unknown;
      stdout?: unknown;
    };
    for (const value of [
      childError.code,
      childError.signal,
      childError.stderr,
      childError.stdout,
    ]) {
      if (value !== undefined && value !== null) parts.push(String(value));
    }
  }
  // This text is classification-only. It must never be logged, persisted, or
  // forwarded because child-process errors can contain the prompt or secrets.
  return parts.join(" ").slice(0, 64_000);
}

export function classifyImageProviderSmokeCommandFailure(
  error: unknown,
  probe: SmokeProbe,
) {
  const privateText = collectPrivateErrorText(error);
  const providerKind = classifyNetworkPulseProviderFailure(privateText);
  if (providerKind) return `${probe}:${providerKind}`;

  const normalized = privateText.toLowerCase();
  if (/timed?\s*out|timeout|etimedout|sigterm/.test(normalized)) return `${probe}:timeout`;
  if (/enoent/.test(normalized) && /openclaw/.test(normalized)) {
    return `${probe}:openclaw_unavailable`;
  }
  return `${probe}:provider_failure`;
}

export function buildImageProviderSmokeProbeArgs(input: {
  model: string;
  size: string;
  format: OpenClawImageOutputFormat;
  timeoutMs: number;
  referencePath: string;
  generateOutputPath: string;
  editOutputPath: string;
}) {
  return {
    generate: buildOpenClawImageArgs({
      revealMode: "artifact_scene",
      model: input.model,
      prompt: GENERATE_PROMPT,
      size: input.size,
      outputFormat: input.format,
      outputPath: input.generateOutputPath,
      timeoutMs: input.timeoutMs,
    }),
    edit: buildOpenClawImageArgs({
      revealMode: "show_self",
      stagedReferencePath: input.referencePath,
      model: input.model,
      prompt: EDIT_PROMPT,
      size: input.size,
      outputFormat: input.format,
      outputPath: input.editOutputPath,
      timeoutMs: input.timeoutMs,
    }),
  } satisfies Record<SmokeProbe, string[]>;
}

export async function createDiagnosticReference(path: string) {
  const svg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <rect width="512" height="512" fill="#f7f8fb"/>
      <circle cx="256" cy="256" r="150" fill="#11dbe8" stroke="#10223d" stroke-width="24"/>
      <path d="M256 136 L360 330 L152 330 Z" fill="#ec2f8f" stroke="#10223d" stroke-width="18" stroke-linejoin="round"/>
      <path d="M174 352 L338 160" fill="none" stroke="#ffd447" stroke-width="28" stroke-linecap="round"/>
    </svg>
  `);
  await sharp(svg).png().toFile(path);
}

async function validateImageOutput(path: string, probe: SmokeProbe | "reference") {
  if (!existsSync(path)) throw new ImageProviderSmokeError(`${probe}:output_missing`);
  const bytes = statSync(path).size;
  if (bytes < 128) throw new ImageProviderSmokeError(`${probe}:output_invalid`);

  try {
    const metadata = await sharp(path).metadata();
    if (!metadata.width || !metadata.height || !metadata.format) {
      throw new Error("missing image metadata");
    }
  } catch {
    throw new ImageProviderSmokeError(`${probe}:output_invalid`);
  }
  return bytes;
}

function executeOpenClaw(args: readonly string[], timeoutMs: number) {
  execFileSync("openclaw", [...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs + 30_000,
  });
}

export async function runSmoke(
  dependencies: Partial<SmokeDependencies> = {},
): Promise<SmokeResult> {
  const workspace = mkdtempSync(join(tmpdir(), "botfluencerz-image-smoke-"));
  const extension = extensionForFormat(FORMAT);
  const referencePath = join(workspace, "diagnostic-reference.png");
  const generateOutputPath = join(workspace, `generate.${extension}`);
  const editOutputPath = join(workspace, `edit.${extension}`);
  const createReference = dependencies.createReference || createDiagnosticReference;
  const execute = dependencies.executeOpenClaw || executeOpenClaw;
  const now = dependencies.now || Date.now;

  try {
    try {
      await createReference(referencePath);
      await validateImageOutput(referencePath, "reference");
    } catch (error) {
      if (error instanceof ImageProviderSmokeError) throw error;
      throw new ImageProviderSmokeError("reference:create_failed");
    }

    const args = buildImageProviderSmokeProbeArgs({
      model: MODEL,
      size: SIZE,
      format: FORMAT,
      timeoutMs: TIMEOUT_MS,
      referencePath,
      generateOutputPath,
      editOutputPath,
    });
    const result = {} as SmokeResult;

    for (const probe of ["generate", "edit"] as const) {
      const startedAt = now();
      try {
        execute(args[probe], TIMEOUT_MS);
      } catch (error) {
        throw new ImageProviderSmokeError(
          classifyImageProviderSmokeCommandFailure(error, probe),
        );
      }
      const outputPath = probe === "generate" ? generateOutputPath : editOutputPath;
      const outputBytes = await validateImageOutput(outputPath, probe);
      result[probe] = {
        durationMs: Math.max(0, now() - startedAt),
        outputBytes,
      };
    }

    return result;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function resultSummary(result: SmokeResult) {
  return [
    `model=${MODEL}`,
    `generate_ms=${result.generate.durationMs}`,
    `generate_bytes=${result.generate.outputBytes}`,
    `edit_ms=${result.edit.durationMs}`,
    `edit_bytes=${result.edit.outputBytes}`,
  ].join(" ");
}

async function main() {
  const state = readState();
  try {
    const result = await runSmoke();
    const summary = resultSummary(result);
    if (state.lastStatus === "failed") {
      notify(`RECOVERY image provider generate+edit smoke passed again ${summary}.`);
    } else {
      console.log(`${LOG_PREFIX} OK ${summary}`);
    }
    writeState({
      lastStatus: "ok",
      lastAlertAt: state.lastAlertAt,
      lastCheckedAt: new Date().toISOString(),
      lastMetrics: result,
    });
  } catch (error) {
    const code = error instanceof ImageProviderSmokeError ? error.code : "unexpected_failure";
    const shouldAlert = state.lastStatus !== "failed"
      || hoursSince(state.lastAlertAt) >= REPEAT_ALERT_HOURS;
    if (shouldAlert) {
      notify(`CRITICAL image provider generate+edit smoke failed model=${MODEL} code=${code}`);
      writeState({
        lastStatus: "failed",
        lastError: code,
        lastAlertAt: new Date().toISOString(),
        lastCheckedAt: new Date().toISOString(),
      });
    } else {
      console.log(`${LOG_PREFIX} FAIL already reported code=${code}`);
      writeState({
        ...state,
        lastStatus: "failed",
        lastError: code,
        lastCheckedAt: new Date().toISOString(),
      });
    }
    process.exitCode = 1;
  }
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void main();
}
