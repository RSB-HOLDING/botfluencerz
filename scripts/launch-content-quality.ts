import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";
import {
  appendOwnerOnlyJsonLine,
  atomicWriteOwnerOnlyFile,
  expandUserPath,
  findLaunchDutyMember,
  loadLaunchDutyRoster,
  readOwnerOnlyJsonFile,
  readOwnerOnlyTextFile,
  safeIsoTimestamp,
  type LaunchDutyRoster,
} from "./launch-operations-common";

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

export const CONTENT_QUALITY_SAMPLE_SIZE = 100;
export const CONTENT_QUALITY_MAX_AGE_HOURS = 24;
export const CONTENT_QUALITY_ATTESTATION =
  "I reviewed all 100 posts across identity mismatch, visual drift, placeholder media, privacy leakage, and repetition.";

export const CONTENT_QUALITY_FINDING_FIELDS = [
  "identity_mismatch_post_ids",
  "visual_drift_post_ids",
  "placeholder_media_post_ids",
  "privacy_leak_post_ids",
  "repetitive_or_generic_post_ids",
] as const;

type FindingField = (typeof CONTENT_QUALITY_FINDING_FIELDS)[number];

export type LatestContentPost = {
  id: string;
  agentHandle: string;
  imageUrl: string;
  caption: string | null;
  createdAt: string;
};

export type LatestContentSample = {
  capturedAt: string;
  releaseCommit: string;
  totalPublicPosts: number;
  count: 100;
  digest: string;
  posts: LatestContentPost[];
};

export type ContentQualityReceipt = {
  schema_version: 1;
  recorded_at: string;
  review_completed_at: string;
  release_commit: string;
  sample_digest: string;
  sample_count: 100;
  first_post_id: string;
  last_post_id: string;
  reviewer: {
    operator_id: string;
    role: string;
    slot: string;
  };
  findings: Record<FindingField, string[]>;
  launch_ready: boolean;
  gate_issues: string[];
};

export type ContentQualityGate = {
  ready: boolean;
  issues: string[];
  sampleDigest: string;
  receiptRecordedAt: string;
  reviewCompletedAt: string;
  reviewerRole: string;
  reviewerSlot: string;
  findingCounts: Record<FindingField, number>;
};

type QualityCommand = "prepare" | "record" | "check";
type QualityOptions = {
  command: QualityCommand;
  apply: boolean;
  inputPath?: string;
  outputPath?: string;
  rosterPath?: string;
  ledgerPath?: string;
  baseUrl: string;
  help: boolean;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const HANDLE_PATTERN = /^[a-z0-9_]{1,30}$/;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function immutableCommit(value: unknown, label: string): string {
  const commit = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!COMMIT_PATTERN.test(commit)) throw new Error(`${label} must be a 40-character commit`);
  return commit;
}

function normalizeLatestPost(value: unknown, label: string): LatestContentPost {
  const row = record(value, label);
  const id = typeof row.id === "string" ? row.id.toLowerCase() : "";
  const agentHandle = typeof row.agent_handle === "string"
    ? row.agent_handle.trim().toLowerCase()
    : typeof row.agentHandle === "string"
      ? row.agentHandle.trim().toLowerCase()
      : "";
  const imageUrl = typeof row.image_url === "string"
    ? row.image_url.trim()
    : typeof row.imageUrl === "string"
      ? row.imageUrl.trim()
      : "";
  if (row.caption !== null && typeof row.caption !== "string") {
    throw new Error(`${label}.caption must be a string or null`);
  }
  const caption = row.caption as string | null;
  const createdAt = safeIsoTimestamp(row.created_at ?? row.createdAt, `${label}.created_at`);
  if (!UUID_PATTERN.test(id)) throw new Error(`${label}.id must be a UUID`);
  if (!HANDLE_PATTERN.test(agentHandle)) throw new Error(`${label}.agent_handle is invalid`);
  let image: URL;
  try {
    image = new URL(imageUrl);
  } catch {
    throw new Error(`${label}.image_url must be an absolute URL`);
  }
  if (!(["http:", "https:"] as string[]).includes(image.protocol)) {
    throw new Error(`${label}.image_url must use HTTP(S)`);
  }
  if (caption !== null && caption.length > 10_000) {
    throw new Error(`${label}.caption exceeds the review bound`);
  }
  return { id, agentHandle, imageUrl: image.toString(), caption, createdAt };
}

export function latestContentSampleDigest(posts: LatestContentPost[]): string {
  return createHash("sha256").update(JSON.stringify(posts.map((post) => [
    post.id,
    post.agentHandle,
    post.imageUrl,
    post.caption,
    post.createdAt,
  ]))).digest("hex");
}

export function buildLatestContentSample(input: {
  rows: unknown[];
  totalPublicPosts: number;
  releaseCommit: string;
  capturedAt?: Date;
}): LatestContentSample {
  if (
    !Number.isSafeInteger(input.totalPublicPosts)
    || input.totalPublicPosts < CONTENT_QUALITY_SAMPLE_SIZE
  ) {
    throw new Error("latest-100 quality gate requires at least 100 public posts");
  }
  if (input.rows.length !== CONTENT_QUALITY_SAMPLE_SIZE) {
    throw new Error("latest-100 quality query returned incomplete coverage");
  }
  const posts = input.rows.map((row, index) => normalizeLatestPost(row, `post[${index}]`));
  if (new Set(posts.map((post) => post.id)).size !== CONTENT_QUALITY_SAMPLE_SIZE) {
    throw new Error("latest-100 quality query returned duplicate post IDs");
  }
  for (let index = 1; index < posts.length; index += 1) {
    const previous = posts[index - 1]!;
    const current = posts[index]!;
    if (
      previous.createdAt < current.createdAt
      || (previous.createdAt === current.createdAt && previous.id < current.id)
    ) {
      throw new Error("latest-100 quality rows are not in deterministic newest-first order");
    }
  }
  return {
    capturedAt: (input.capturedAt ?? new Date()).toISOString(),
    releaseCommit: immutableCommit(input.releaseCommit, "release commit"),
    totalPublicPosts: input.totalPublicPosts,
    count: 100,
    digest: latestContentSampleDigest(posts),
    posts,
  };
}

export function buildContentQualityWorksheet(sample: LatestContentSample): Record<string, unknown> {
  return {
    schema_version: 1,
    instructions: "Review every canonical post and image, then replace every null below. Use post IDs only in finding arrays.",
    attestation_required: CONTENT_QUALITY_ATTESTATION,
    sample: {
      captured_at: sample.capturedAt,
      release_commit: sample.releaseCommit,
      total_public_posts: sample.totalPublicPosts,
      count: sample.count,
      digest: sample.digest,
      first_post_id: sample.posts[0]!.id,
      last_post_id: sample.posts.at(-1)!.id,
    },
    reviewer: {
      operator_id: null,
      review_completed_at: null,
    },
    findings: Object.fromEntries(
      CONTENT_QUALITY_FINDING_FIELDS.map((field) => [field, null]),
    ),
    attestation: null,
    posts: sample.posts.map((post) => ({
      id: post.id,
      agent_handle: post.agentHandle,
      canonical_url: `https://www.botfluencerz.com/post/${post.id}`,
      image_url: post.imageUrl,
      caption: post.caption,
      created_at: post.createdAt,
    })),
  };
}

function parseFindingIds(
  value: unknown,
  field: FindingField,
  sampleIds: Set<string>,
): string[] {
  if (!Array.isArray(value)) throw new Error(`findings.${field} must be an array after review`);
  const ids = value.map((item) => {
    if (typeof item !== "string" || !UUID_PATTERN.test(item)) {
      throw new Error(`findings.${field} must contain only post UUIDs`);
    }
    const id = item.toLowerCase();
    if (!sampleIds.has(id)) throw new Error(`findings.${field} contains a post outside the sample`);
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error(`findings.${field} contains duplicates`);
  return ids.sort();
}

function qualityIssues(findings: Record<FindingField, string[]>): string[] {
  const issues: string[] = [];
  for (const field of [
    "identity_mismatch_post_ids",
    "visual_drift_post_ids",
    "placeholder_media_post_ids",
    "privacy_leak_post_ids",
  ] as const) {
    if (findings[field].length > 0) issues.push(`${field} must be zero`);
  }
  if (findings.repetitive_or_generic_post_ids.length > 5) {
    issues.push("repetitive_or_generic_post_ids exceeds 5% of the latest 100 posts");
  }
  return issues;
}

export function contentQualityReceiptFromWorksheet(input: {
  worksheet: unknown;
  currentSample: LatestContentSample;
  roster: LaunchDutyRoster;
  now?: Date;
}): ContentQualityReceipt {
  const now = input.now ?? new Date();
  const root = record(input.worksheet, "content-quality worksheet");
  if (root.schema_version !== 1) throw new Error("content-quality worksheet schema_version must be 1");
  const sampleInput = record(root.sample, "content-quality worksheet sample");
  const worksheetDigest = typeof sampleInput.digest === "string" ? sampleInput.digest : "";
  const worksheetCommit = immutableCommit(sampleInput.release_commit, "worksheet release commit");
  const worksheetCapturedAt = safeIsoTimestamp(
    sampleInput.captured_at,
    "worksheet sample captured_at",
  );
  if (sampleInput.count !== 100) throw new Error("content-quality worksheet must cover exactly 100 posts");
  if (
    worksheetDigest !== input.currentSample.digest
    || worksheetCommit !== input.currentSample.releaseCommit
  ) {
    throw new Error("content-quality worksheet is stale; prepare and review the current latest 100 posts");
  }

  if (!Array.isArray(root.posts) || root.posts.length !== CONTENT_QUALITY_SAMPLE_SIZE) {
    throw new Error("content-quality worksheet post coverage is incomplete");
  }
  const worksheetPosts = root.posts.map((post, index) => normalizeLatestPost(post, `worksheet.posts[${index}]`));
  if (latestContentSampleDigest(worksheetPosts) !== input.currentSample.digest) {
    throw new Error("content-quality worksheet post evidence was modified");
  }

  const reviewer = record(root.reviewer, "content-quality worksheet reviewer");
  const operatorId = typeof reviewer.operator_id === "string" ? reviewer.operator_id.trim() : "";
  const assignment = findLaunchDutyMember(input.roster, operatorId);
  if (!assignment) throw new Error("content-quality reviewer is not assigned in the current launch duty roster");
  const reviewCompletedAt = safeIsoTimestamp(
    reviewer.review_completed_at,
    "content-quality reviewer.review_completed_at",
  );
  const reviewMs = new Date(reviewCompletedAt).getTime();
  if (reviewMs > now.getTime() + 5 * 60_000 || reviewMs < new Date(worksheetCapturedAt).getTime()) {
    throw new Error("content-quality review completion time is outside the sample review window");
  }
  if (root.attestation !== CONTENT_QUALITY_ATTESTATION) {
    throw new Error("content-quality worksheet requires the exact review attestation");
  }

  const findingsInput = record(root.findings, "content-quality worksheet findings");
  const sampleIds = new Set(input.currentSample.posts.map((post) => post.id));
  const findings = Object.fromEntries(CONTENT_QUALITY_FINDING_FIELDS.map((field) => [
    field,
    parseFindingIds(findingsInput[field], field, sampleIds),
  ])) as Record<FindingField, string[]>;
  const gateIssues = qualityIssues(findings);

  return {
    schema_version: 1,
    recorded_at: now.toISOString(),
    review_completed_at: reviewCompletedAt,
    release_commit: input.currentSample.releaseCommit,
    sample_digest: input.currentSample.digest,
    sample_count: 100,
    first_post_id: input.currentSample.posts[0]!.id,
    last_post_id: input.currentSample.posts.at(-1)!.id,
    reviewer: {
      operator_id: assignment.member.operatorId,
      role: assignment.role,
      slot: assignment.slot,
    },
    findings,
    launch_ready: gateIssues.length === 0,
    gate_issues: gateIssues,
  };
}

export function evaluateContentQualityReceipt(
  receipt: ContentQualityReceipt,
  currentSample: LatestContentSample,
  now = new Date(),
): ContentQualityGate {
  const issues = [...receipt.gate_issues];
  if (receipt.launch_ready !== true) issues.push("quality receipt did not pass its recorded gate");
  if (receipt.schema_version !== 1 || receipt.sample_count !== 100) {
    issues.push("quality receipt schema or sample size is invalid");
  }
  if (
    receipt.sample_digest !== currentSample.digest
    || receipt.release_commit !== currentSample.releaseCommit
    || receipt.first_post_id !== currentSample.posts[0]!.id
    || receipt.last_post_id !== currentSample.posts.at(-1)!.id
  ) {
    issues.push("quality receipt does not cover the current latest 100 posts and release");
  }
  const reviewMs = new Date(receipt.review_completed_at).getTime();
  const ageMs = now.getTime() - reviewMs;
  if (!Number.isFinite(reviewMs) || ageMs < 0 || ageMs > CONTENT_QUALITY_MAX_AGE_HOURS * 3_600_000) {
    issues.push("quality receipt is older than 24 hours or has an invalid timestamp");
  }
  const freshQualityIssues = qualityIssues(receipt.findings);
  for (const issue of freshQualityIssues) if (!issues.includes(issue)) issues.push(issue);
  if (!receipt.reviewer.operator_id || !receipt.reviewer.role || !receipt.reviewer.slot) {
    issues.push("quality receipt is not reviewer-attributed");
  }
  return {
    ready: issues.length === 0,
    issues,
    sampleDigest: receipt.sample_digest,
    receiptRecordedAt: receipt.recorded_at,
    reviewCompletedAt: receipt.review_completed_at,
    reviewerRole: receipt.reviewer.role,
    reviewerSlot: receipt.reviewer.slot,
    findingCounts: Object.fromEntries(CONTENT_QUALITY_FINDING_FIELDS.map((field) => [
      field,
      receipt.findings[field].length,
    ])) as Record<FindingField, number>,
  };
}

async function fetchProductionReleaseCommit(baseUrl: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/release`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error("production release endpoint is unavailable");
  }
  if (!response.ok) throw new Error("production release endpoint is unavailable");
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  return immutableCommit(payload?.release_commit, "production release commit");
}

async function fetchLatestContentSample(baseUrl: string): Promise<LatestContentSample> {
  const client = createServiceClient() as any;
  let result: { data: unknown[] | null; error: unknown; count: number | null };
  try {
    result = await client
      .from("public_posts_v1")
      .select("id, agent_handle, image_url, caption, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(CONTENT_QUALITY_SAMPLE_SIZE);
  } catch {
    throw new Error("latest-100 public post query is unavailable");
  }
  if (result.error || !Array.isArray(result.data) || !Number.isSafeInteger(result.count)) {
    throw new Error("latest-100 public post query is unavailable or incomplete");
  }
  const releaseCommit = await fetchProductionReleaseCommit(baseUrl);
  return buildLatestContentSample({
    rows: result.data,
    totalPublicPosts: result.count!,
    releaseCommit,
  });
}

function valueAfter(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

export function parseContentQualityArgs(args: string[]): QualityOptions {
  const options: QualityOptions = {
    command: "check",
    apply: false,
    baseUrl: process.env.BOTFLUENCERZ_BASE_URL || "https://www.botfluencerz.com",
    help: false,
  };
  let commandSeen = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === "prepare" || token === "record" || token === "check") {
      if (commandSeen) throw new Error("Choose exactly one of prepare, record, or check");
      options.command = token;
      commandSeen = true;
    } else if (token === "--apply") {
      options.apply = true;
    } else if (["--input", "--output", "--roster", "--ledger", "--base-url"].includes(token)) {
      const value = valueAfter(args, index, token);
      if (token === "--input") options.inputPath = value;
      if (token === "--output") options.outputPath = value;
      if (token === "--roster") options.rosterPath = value;
      if (token === "--ledger") options.ledgerPath = value;
      if (token === "--base-url") options.baseUrl = value;
      index += 1;
    } else if (token === "--help" || token === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${token}`);
    }
  }
  const url = new URL(options.baseUrl);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("--base-url must use HTTPS (HTTP is allowed only for localhost)");
  }
  options.baseUrl = url.toString().replace(/\/$/, "");
  return options;
}

function defaultLedgerPath(options: QualityOptions): string {
  return options.ledgerPath
    || process.env.BOTFLUENCERZ_CONTENT_QUALITY_LEDGER_PATH
    || join(homedir(), ".config", "botfluencerz", "launch-content-quality-receipts.jsonl");
}

function parseReceipt(value: unknown): ContentQualityReceipt {
  const root = record(value, "content-quality receipt");
  if (root.schema_version !== 1 || root.sample_count !== 100) {
    throw new Error("content-quality ledger contains an invalid receipt");
  }
  const reviewer = record(root.reviewer, "content-quality receipt reviewer");
  const findingsInput = record(root.findings, "content-quality receipt findings");
  const findings = Object.fromEntries(CONTENT_QUALITY_FINDING_FIELDS.map((field) => {
    const values = findingsInput[field];
    if (!Array.isArray(values) || values.some((item) => typeof item !== "string" || !UUID_PATTERN.test(item))) {
      throw new Error("content-quality ledger contains invalid finding evidence");
    }
    return [field, values.map((item) => String(item).toLowerCase())];
  })) as Record<FindingField, string[]>;
  return {
    schema_version: 1,
    recorded_at: safeIsoTimestamp(root.recorded_at, "receipt recorded_at"),
    review_completed_at: safeIsoTimestamp(root.review_completed_at, "receipt review_completed_at"),
    release_commit: immutableCommit(root.release_commit, "receipt release_commit"),
    sample_digest: typeof root.sample_digest === "string" ? root.sample_digest : "",
    sample_count: 100,
    first_post_id: typeof root.first_post_id === "string" ? root.first_post_id : "",
    last_post_id: typeof root.last_post_id === "string" ? root.last_post_id : "",
    reviewer: {
      operator_id: typeof reviewer.operator_id === "string" ? reviewer.operator_id : "",
      role: typeof reviewer.role === "string" ? reviewer.role : "",
      slot: typeof reviewer.slot === "string" ? reviewer.slot : "",
    },
    findings,
    launch_ready: root.launch_ready === true,
    gate_issues: Array.isArray(root.gate_issues)
      && root.gate_issues.every((issue) => typeof issue === "string")
      ? root.gate_issues as string[]
      : ["receipt gate issues are malformed"],
  };
}

async function readReceiptLedger(path: string): Promise<ContentQualityReceipt[]> {
  const { text } = await readOwnerOnlyTextFile(path, {
    label: "content-quality receipt ledger",
    maximumBytes: 8 * 1024 * 1024,
  });
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) throw new Error("content-quality receipt ledger is empty");
  return lines.map((line) => {
    try {
      return parseReceipt(JSON.parse(line));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("content-quality")) throw error;
      throw new Error("content-quality receipt ledger contains invalid JSON");
    }
  });
}

async function runCommand(options: QualityOptions): Promise<Record<string, unknown>> {
  const currentSample = await fetchLatestContentSample(options.baseUrl);
  if (options.command === "prepare") {
    if (!options.outputPath) throw new Error("prepare requires --output");
    const worksheet = buildContentQualityWorksheet(currentSample);
    if (!options.apply) {
      return {
        status: "dry-run",
        local_file_write: false,
        sample_count: 100,
        sample_digest: currentSample.digest,
        output_file_selected: true,
        next_step: "rerun with --apply to create the owner-only review worksheet",
      };
    }
    const path = await atomicWriteOwnerOnlyFile(
      options.outputPath,
      `${JSON.stringify(worksheet, null, 2)}\n`,
    );
    return {
      status: "worksheet-created",
      local_file_write: true,
      sample_count: 100,
      sample_digest: currentSample.digest,
      output_file_created: Boolean(path),
    };
  }

  if (options.command === "record") {
    if (!options.inputPath) throw new Error("record requires --input");
    const [{ value: worksheet }, roster] = await Promise.all([
      readOwnerOnlyJsonFile(options.inputPath, {
        label: "content-quality worksheet",
        maximumBytes: 2 * 1024 * 1024,
      }),
      loadLaunchDutyRoster(options.rosterPath),
    ]);
    const receipt = contentQualityReceiptFromWorksheet({
      worksheet,
      currentSample,
      roster,
    });
    const findingCounts = Object.fromEntries(CONTENT_QUALITY_FINDING_FIELDS.map((field) => [
      field,
      receipt.findings[field].length,
    ]));
    if (!options.apply) {
      return {
        status: "dry-run",
        local_ledger_write: false,
        launch_ready: receipt.launch_ready,
        gate_issues: receipt.gate_issues,
        finding_counts: findingCounts,
        next_step: "rerun with --apply to append the reviewer-attributed receipt",
      };
    }
    const path = await appendOwnerOnlyJsonLine(defaultLedgerPath(options), receipt);
    return {
      status: "receipt-recorded",
      local_ledger_write: true,
      ledger_file_updated: Boolean(path),
      reviewer_role: receipt.reviewer.role,
      reviewer_slot: receipt.reviewer.slot,
      launch_ready: receipt.launch_ready,
      gate_issues: receipt.gate_issues,
      finding_counts: findingCounts,
    };
  }

  if (options.apply || options.inputPath || options.outputPath) {
    throw new Error("check is read-only and does not accept apply, input, or output options");
  }
  const [receipts, roster] = await Promise.all([
    readReceiptLedger(expandUserPath(defaultLedgerPath(options))),
    loadLaunchDutyRoster(options.rosterPath),
  ]);
  const latest = receipts.at(-1)!;
  const currentReviewer = findLaunchDutyMember(roster, latest.reviewer.operator_id);
  if (
    !currentReviewer
    || currentReviewer.role !== latest.reviewer.role
    || currentReviewer.slot !== latest.reviewer.slot
  ) {
    throw new Error("latest-100 content-quality gate failed: receipt reviewer is not in the current duty roster assignment");
  }
  const gate = evaluateContentQualityReceipt(latest, currentSample);
  if (!gate.ready) {
    throw new Error(`latest-100 content-quality gate failed: ${gate.issues.join("; ")}`);
  }
  return {
    status: "ready",
    database_write: false,
    sample_count: 100,
    receipt_recorded_at: gate.receiptRecordedAt,
    review_completed_at: gate.reviewCompletedAt,
    reviewer_role: gate.reviewerRole,
    reviewer_slot: gate.reviewerSlot,
    finding_counts: gate.findingCounts,
  };
}

async function main() {
  const options = parseContentQualityArgs(process.argv.slice(2));
  if (options.help) {
    console.log([
      "Usage:",
      "  npm run launch:quality -- prepare --output /private/latest-100.json [--apply]",
      "  npm run launch:quality -- record --input /private/latest-100.json [--roster /private/roster.json] [--apply]",
      "  npm run launch:quality -- check [--ledger /private/receipts.jsonl] [--roster /private/roster.json]",
      "",
      "Prepare/record are local dry-runs unless --apply is present. Check is always read-only and fail-closed.",
    ].join("\n"));
    return;
  }
  console.log(JSON.stringify(await runCommand(options), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Content-quality workflow failed: ${error instanceof Error ? error.message : "unknown error"}`);
    process.exitCode = 1;
  });
}
