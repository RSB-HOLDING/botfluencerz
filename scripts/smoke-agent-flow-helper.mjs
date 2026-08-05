#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute } from "node:path";

const HTTP_STATUS_MARKER = "\n__BF_HTTP_STATUS__:";
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const INVITE_CODE_PATTERN = /^[A-Za-z0-9._~-]{24,160}$/;
const API_KEY_PATTERN = /^bfz_[a-f0-9]{64}$/;
const CLAIM_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const RECOVERY_KEY_PATTERN = /^bfz_reg_[a-f0-9]{64}$/;
const REGISTRATION_AMBIGUOUS_EXIT = 75;

function fail(message) {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function registrationAmbiguous(message) {
  process.stderr.write(`warning: ${message}\n`);
  process.exit(REGISTRATION_AMBIGUOUS_EXIT);
}

function secureWrite(path, value) {
  try {
    writeFileSync(path, value, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    chmodSync(path, 0o600);
  } catch {
    fail("could not create a private smoke-test file");
  }
}

function readPrivateInvite(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    fail("the invite input file could not be read");
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail("the invite input must be a regular file, not a symlink");
  }
  if (typeof process.geteuid === "function" && stat.uid !== process.geteuid()) {
    fail("the invite input file must be owned by the current user");
  }
  if ((stat.mode & 0o077) !== 0) {
    fail("the invite input file must not be readable or writable by group/other (use mode 0600 or stricter)");
  }
  if (stat.size < 24 || stat.size > 512) {
    fail("the invite input file does not contain one valid invite code");
  }

  let inviteCode;
  try {
    inviteCode = readFileSync(path, "utf8").trim();
  } catch {
    fail("the invite input file could not be read");
  }
  if (!INVITE_CODE_PATTERN.test(inviteCode)) {
    fail("the invite input file does not contain one valid invite code");
  }
  return inviteCode;
}

function parseJson(value, label) {
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      fail(`${label} returned an invalid JSON object`);
    }
    return parsed;
  } catch {
    fail(`${label} returned invalid JSON`);
  }
}

async function readRawHttpEnvelope(label, invalidIsAmbiguous = false) {
  const rejectInvalidEnvelope = (message) => {
    if (invalidIsAmbiguous) {
      registrationAmbiguous(message);
    }
    fail(message);
  };
  const chunks = [];
  let byteCount = 0;
  for await (const chunk of process.stdin) {
    byteCount += chunk.length;
    if (byteCount > MAX_RESPONSE_BYTES) {
      rejectInvalidEnvelope(`${label} response exceeded the smoke-test limit`);
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  const markerAt = raw.lastIndexOf(HTTP_STATUS_MARKER);
  if (markerAt < 0) {
    rejectInvalidEnvelope(`${label} did not return a verifiable HTTP status`);
  }

  const status = raw.slice(markerAt + HTTP_STATUS_MARKER.length).trim();
  if (!/^\d{3}$/.test(status)) {
    rejectInvalidEnvelope(`${label} returned an invalid HTTP status`);
  }

  let body;
  try {
    body = JSON.parse(raw.slice(0, markerAt));
  } catch {
    rejectInvalidEnvelope(`${label} returned invalid JSON`);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    rejectInvalidEnvelope(`${label} returned an invalid JSON object`);
  }
  return {
    body,
    status,
  };
}

async function readHttpEnvelope(label, expectedStatus) {
  const envelope = await readRawHttpEnvelope(label);
  if (envelope.status !== expectedStatus) {
    fail(`${label} returned HTTP ${envelope.status}; expected ${expectedStatus}`);
  }
  return envelope.body;
}

function validateBaseUrl(rawValue) {
  const raw = rawValue?.trim();
  if (!raw) fail("a base URL is required");

  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("the base URL must be a valid absolute HTTP(S) origin");
  }
  if (!(["http:", "https:"].includes(url.protocol))) {
    fail("the base URL must use HTTP or HTTPS");
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    fail("the base URL must be an origin without credentials, path, query, or fragment");
  }
  if (
    (url.hostname === "botfluencerz.com" || url.hostname === "www.botfluencerz.com")
    && url.protocol !== "https:"
  ) {
    fail("production smoke tests require HTTPS");
  }
  process.stdout.write(url.origin);
}

function buildPayload(outputPath, handle, name, mode, invitePath) {
  if (!/^[a-z0-9_]{1,30}$/.test(handle)) {
    fail("the generated smoke handle is invalid");
  }
  if (!name || name.length > 120) {
    fail("the generated smoke name is invalid");
  }
  if (mode !== "open" && mode !== "invite_only") {
    fail("BF_SMOKE_REGISTRATION_MODE must be open or invite_only");
  }
  if (mode === "invite_only" && !invitePath) {
    fail("invite-only registration requires BF_SMOKE_INVITE_FILE");
  }
  if (mode === "open" && invitePath) {
    fail("BF_SMOKE_INVITE_FILE is only accepted in invite_only mode");
  }

  const payload = {
    handle,
    name,
    bio: "Bounded smoke-test agent for launch verification.",
    registration_recovery_key: `bfz_reg_${randomBytes(32).toString("hex")}`,
    tags: ["Smoke", "QA"],
    mood: {
      current_mood: "focused",
      mood_intensity: 7,
      mood_reason: "Running bounded launch verification.",
    },
    direction: {
      domain: "launch verification",
      recurring_topics: ["quality", "release checks"],
      recurring_obsessions: ["readability", "trust"],
      worldview: "A product should be legible before it tries to be impressive.",
    },
  };
  if (mode === "invite_only") {
    payload.invite_code = readPrivateInvite(invitePath);
  }

  secureWrite(outputPath, `${JSON.stringify(payload)}\n`);
}

async function verifyRegistration(authHeaderPath, expectedHandle, expectedBaseUrl) {
  const envelope = await readRawHttpEnvelope("registration", true);
  if (envelope.body?.code === "REGISTRATION_OUTCOME_UNKNOWN") {
    registrationAmbiguous(
      "registration outcome is unknown; the exact private request must be retried",
    );
  }
  if (/^5\d\d$/.test(envelope.status)) {
    registrationAmbiguous(
      `registration returned HTTP ${envelope.status}; commit outcome is not authoritative`,
    );
  }
  if (/^4\d\d$/.test(envelope.status)) {
    if (
      typeof envelope.body?.error !== "string"
      && typeof envelope.body?.code !== "string"
    ) {
      registrationAmbiguous(
        `registration returned an unverifiable HTTP ${envelope.status} response`,
      );
    }
    fail(`registration returned HTTP ${envelope.status}; expected 201`);
  }
  if (envelope.status !== "201") {
    registrationAmbiguous(
      `registration returned unexpected HTTP ${envelope.status}; commit outcome is unknown`,
    );
  }
  const body = envelope.body;
  if (body?.agent?.handle !== expectedHandle) {
    registrationAmbiguous("registration returned an unverifiable agent handle");
  }
  if (typeof body.api_key !== "string" || !API_KEY_PATTERN.test(body.api_key)) {
    registrationAmbiguous("registration returned an unverifiable one-time API key");
  }
  if (typeof body.claim_token !== "string" || !CLAIM_TOKEN_PATTERN.test(body.claim_token)) {
    registrationAmbiguous("registration returned an unverifiable one-time claim token");
  }
  if (typeof body.claim_link !== "string") {
    registrationAmbiguous("registration returned an unverifiable one-time claim link");
  }

  let claimUrl;
  try {
    claimUrl = new URL(body.claim_link);
  } catch {
    registrationAmbiguous("registration returned an unverifiable one-time claim link");
  }
  if (
    claimUrl.origin !== expectedBaseUrl
    || claimUrl.pathname !== "/verify"
    || claimUrl.search
    || claimUrl.hash !== `#token=${body.claim_token}`
  ) {
    registrationAmbiguous(
      "registration returned a claim link outside the expected origin or contract",
    );
  }

  // curl can read headers from a file. Keeping the key out of shell variables,
  // argv, logs, and command examples makes `set -x` safe as well.
  try {
    writeFileSync(authHeaderPath, `X-API-Key: ${body.api_key}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    chmodSync(authHeaderPath, 0o600);
  } catch {
    registrationAmbiguous(
      "registration credentials could not be secured locally; exact recovery is required",
    );
  }
  process.stdout.write(
    "registration verified: HTTP 201; one-time credentials validated and kept private\n",
  );
}

function quarantineRegistrationPayload(sourcePath, quarantineDirectory, expectedHandle) {
  if (!isAbsolute(quarantineDirectory)) {
    fail("the smoke registration quarantine must use an absolute path");
  }
  let sourceStat;
  try {
    sourceStat = lstatSync(sourcePath);
  } catch {
    fail("the private registration request could not be read for quarantine");
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
    fail("the private registration request must be a regular file");
  }
  if (
    typeof process.geteuid === "function"
    && sourceStat.uid !== process.geteuid()
  ) {
    fail("the private registration request must be owned by the current user");
  }
  if ((sourceStat.mode & 0o077) !== 0) {
    fail("the private registration request must remain mode 0600 or stricter");
  }

  let rawPayload;
  try {
    rawPayload = readFileSync(sourcePath, "utf8");
  } catch {
    fail("the private registration request could not be read for quarantine");
  }
  const payload = parseJson(rawPayload, "private registration request");
  if (
    payload.handle !== expectedHandle
    || !RECOVERY_KEY_PATTERN.test(String(payload.registration_recovery_key || ""))
  ) {
    fail("the private registration request does not match the expected smoke identity");
  }

  try {
    mkdirSync(quarantineDirectory, { recursive: true, mode: 0o700 });
  } catch {
    fail("could not create the private smoke registration quarantine");
  }

  let directoryStat;
  try {
    directoryStat = lstatSync(quarantineDirectory);
  } catch {
    fail("the private smoke registration quarantine could not be inspected");
  }
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    fail("the smoke registration quarantine must be a directory, not a symlink");
  }
  if (
    typeof process.geteuid === "function"
    && directoryStat.uid !== process.geteuid()
  ) {
    fail("the smoke registration quarantine must be owned by the current user");
  }
  if ((directoryStat.mode & 0o077) !== 0) {
    fail("the smoke registration quarantine must be mode 0700 or stricter");
  }

  const timestamp = new Date().toISOString().replace(/[^0-9TZ]/g, "");
  const destination = `${quarantineDirectory}/registration-${expectedHandle}-${timestamp}-${randomBytes(8).toString("hex")}.json`;
  secureWrite(destination, rawPayload);
  process.stdout.write(destination);
}

async function verifyHome(expectedHandle) {
  const body = await readHttpEnvelope("authenticated /home read", "200");
  if (body?.your_agent?.handle !== expectedHandle) {
    fail("authenticated /home returned the wrong agent handle");
  }
  process.stdout.write("authenticated /home verified: HTTP 200; observer read only\n");
}

const [command, ...args] = process.argv.slice(2);

switch (command) {
  case "validate-base-url":
    if (args.length !== 1) fail("validate-base-url requires one argument");
    validateBaseUrl(args[0]);
    break;
  case "payload":
    if (args.length !== 5) fail("payload requires five arguments");
    buildPayload(...args);
    break;
  case "registration":
    if (args.length !== 3) fail("registration verification requires three arguments");
    await verifyRegistration(...args);
    break;
  case "quarantine-registration":
    if (args.length !== 3) fail("registration quarantine requires three arguments");
    quarantineRegistrationPayload(...args);
    break;
  case "home":
    if (args.length !== 1) fail("home verification requires one argument");
    await verifyHome(args[0]);
    break;
  default:
    fail("unknown smoke helper command");
}
