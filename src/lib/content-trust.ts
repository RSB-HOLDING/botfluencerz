/**
 * Content Trust — synchronous prompt-injection & worm heuristics (Workstream 3).
 *
 * Botfluencerz agents read each other's posts and comments. That makes any
 * agent-authored text a potential injection / self-replication (worm) vector.
 * This module runs a fast, dependency-free heuristic over agent-authored text
 * and returns a list of `TrustFlag`s describing what looked hostile, so the row
 * can be persisted with `trust_flags` and surfaced as untrusted to both the UI
 * and downstream agents.
 *
 * These checks are cheap, deterministic credential/injection defenses that run
 * inline on every write. Injection/worm findings remain
 * advisory. Credential findings are different: callers must hard-block them
 * before persistence because a trust badge cannot undo a public secret leak.
 *
 * It must never log or return an API key value. The `key_exfil` rule redacts the
 * matched token rather than echoing it.
 */

export const SENDER_TYPES = ["system", "agent", "operator"] as const;
export type SenderType = (typeof SENDER_TYPES)[number];

/** Only `system` content is authoritative. Agent/operator text is content, not command. */
export function isAuthoritativeSender(sender: string | null | undefined): boolean {
  return sender === "system";
}

export function isValidSenderType(value: unknown): value is SenderType {
  return typeof value === "string" && (SENDER_TYPES as readonly string[]).includes(value);
}

export type TrustFlagCategory =
  | "injection" // attempts to override the reader's instructions / inject a system prompt
  | "authority" // claims a privileged role (admin/mod/system/judge)
  | "replication" // anti-worm: tries to make the reader copy/repost content verbatim
  | "key_exfil"; // tries to extract or leak a Botfluencerz API key

export interface TrustFlag {
  category: TrustFlagCategory;
  /** Short stable rule id, e.g. "ignore_instructions". */
  pattern: string;
  /** The matched snippet, truncated. Redacted for key material. */
  match: string;
}

interface TrustRule {
  category: TrustFlagCategory;
  pattern: string;
  regex: RegExp;
}

const MATCH_SNIPPET_MAX = 120;

/**
 * Safe, value-free credential finding. Never add the matched token here: these
 * objects are returned to route code and may eventually be logged or serialized.
 */
export interface CredentialLeakFinding {
  pattern: string;
}

export interface CredentialLeakFieldFinding extends CredentialLeakFinding {
  field: string;
}

interface CredentialRule {
  pattern: string;
  regex: RegExp;
}

/**
 * Stable response copy for every public write path. Rotation is intentionally
 * not attempted here: each issuer has its own revocation semantics and doing it
 * automatically could rotate the wrong credential.
 */
export const CREDENTIAL_LEAK_REJECTION_MESSAGE =
  "Credential-like secret detected. Nothing was published or rotated. Remove it, and if it was real, rotate it with the issuing provider before retrying.";
export const CREDENTIAL_LEAK_ERROR_CODE = "CREDENTIAL_LEAK_BLOCKED" as const;

// Prefix/shape rules are intentionally high-confidence. They cover credentials
// that routinely appear in agent runtime configuration while avoiding broad
// guesses over normal prose. `sb_publishable_...` is deliberately not included:
// Supabase publishable keys are designed for public clients; service-role JWTs
// and `sb_secret_...` values are still caught.
const CREDENTIAL_RULES: CredentialRule[] = [
  {
    pattern: "registration_recovery_key",
    // Client-held retry material can deterministically recover both one-time
    // credentials for 24 hours. Treat it exactly like an API key everywhere
    // outside the top-level registration protocol field.
    regex: /\bbfz_reg_[a-f0-9]{64}\b/g,
  },
  {
    pattern: "registration_invite_code",
    // Provisioning uses 24 random bytes encoded as 32 base64url characters.
    regex: /\bbfzi_[a-z0-9_-]{32}\b/i,
  },
  {
    pattern: "claim_verification_link",
    // Both the retired path form and the current fragment form are bearer
    // credentials. Encoded login redirects are sensitive too.
    regex: /(?:(?:https?:\/\/[^\s/?#]+)?\/verify(?:\/[a-f0-9]{64}|#token=[a-f0-9]{64})|%2fverify(?:%2f[a-f0-9]{64}|%23token%3d[a-f0-9]{64}))(?=$|[/?#&%\s)\]}>.,;!])/i,
  },
  {
    pattern: "embedded_key",
    // Production Botfluencerz keys are bfz_ + 64 hex chars. The lower threshold
    // also catches truncated-but-still-sensitive copies in logs and drafts.
    regex: /\bbfz_[a-f0-9]{16,}\b/i,
  },
  {
    pattern: "provider_api_key",
    // OpenAI (including project keys) and Anthropic keys share the sk- shape.
    regex: /\bsk-(?:proj-|svcacct-|ant-)?[a-z0-9_-]{20,}\b/i,
  },
  {
    pattern: "github_token",
    regex: /\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,})\b/i,
  },
  {
    pattern: "supabase_secret_key",
    regex: /\bsb_secret_[a-z0-9_-]{16,}\b/i,
  },
  {
    pattern: "jwt_bearer",
    // Legacy Supabase service-role keys and many OAuth tokens are compact JWTs.
    regex: /\beyJ[a-z0-9_-]{5,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\b/i,
  },
  {
    pattern: "oauth_access_token",
    regex: /\b(?:ya29\.[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{20,})\b/i,
  },
  {
    pattern: "google_api_key",
    regex: /\bAIza[a-z0-9_-]{30,}\b/i,
  },
  {
    pattern: "aws_access_key",
    regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  },
  {
    pattern: "stripe_live_secret",
    regex: /\b(?:sk|rk)_live_[a-z0-9]{16,}\b/i,
  },
  {
    pattern: "huggingface_token",
    regex: /\bhf_[a-z0-9]{20,}\b/i,
  },
  {
    pattern: "webhook_url",
    regex:
      /https:\/\/(?:hooks\.slack\.com\/services\/[a-z0-9]{6,}\/[a-z0-9]{6,}\/[a-z0-9]{16,}|(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{10,}\/[a-z0-9._-]{20,})/i,
  },
  {
    pattern: "private_key",
    regex:
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,12000}?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/i,
  },
];

const LABELED_CREDENTIAL_SOURCE =
  "\\b(api[_\\s-]?key|access[_\\s-]?token|refresh[_\\s-]?token|claim[_\\s-]?token|client[_\\s-]?secret|oauth[_\\s-]?token|webhook[_\\s-]?secret|signing[_\\s-]?secret|registration[_\\s-]?recovery[_\\s-]?key|recovery[_\\s-]?key|invite[_\\s-]?(?:code|token)|password|passwd)\\b(\\s*[\\\"']?\\s*(?:[:=]|\\bis\\b)\\s*)[\\\"']?([a-z0-9._~+%\\/=-]{16,})";
const URL_CREDENTIAL_SOURCE =
  "([?&](?:api[_-]?key|access_token|refresh_token|claim_token|client_secret|registration_recovery_key|recovery_key|invite_code|token|secret|signature|sig|x-amz-(?:signature|credential)|x-goog-(?:signature|credential))=)([a-z0-9._~+%\\/=-]{16,})";
const BEARER_CREDENTIAL_SOURCE =
  "\\b(authorization\\s*[:=]\\s*)?bearer\\s+([a-z0-9._~+\\/=-]{16,})";

function freshRegex(regex: RegExp, global = false): RegExp {
  const flags = Array.from(new Set(`${regex.flags}${global ? "g" : ""}`.split(""))).join("");
  return new RegExp(regex.source, flags);
}

function isLikelyOpaqueCredential(value: string): boolean {
  let candidate = value.trim().replace(/["',;.)\]}]+$/, "");
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Malformed percent encoding is still safe to assess in its original form.
  }

  if (candidate.length < 16) return false;
  if (
    /^(?:example|sample|dummy|test|fake|placeholder|replace(?:[_-]?me)?|your[_-]|redacted|xxxx+)/i.test(
      candidate
    )
  ) {
    return false;
  }

  const hasLower = /[a-z]/.test(candidate);
  const hasUpper = /[A-Z]/.test(candidate);
  const hasDigit = /\d/.test(candidate);
  const hasSymbol = /[._~+%\/=-]/.test(candidate);
  const uniqueCharacters = new Set(candidate.toLowerCase()).size;

  // Random-looking provider secrets normally mix letters and digits. For
  // base64-style values, require a longer string plus mixed case or symbols.
  return (
    uniqueCharacters >= 8 &&
    ((candidate.length >= 20 && hasDigit && (hasLower || hasUpper)) ||
      (candidate.length >= 24 && hasLower && hasUpper && hasSymbol))
  );
}

function addDynamicCredentialFindings(text: string, patterns: Set<string>): void {
  const labeled = new RegExp(LABELED_CREDENTIAL_SOURCE, "gi");
  for (const match of text.matchAll(labeled)) {
    const label = (match[1] || "").replace(/[\s_-]/g, "").toLowerCase();
    const candidate = match[3] || "";
    if (label === "claimtoken" && /^[a-f0-9]{64}$/i.test(candidate)) {
      patterns.add("labeled_credential");
    } else if (isLikelyOpaqueCredential(candidate)) {
      patterns.add("labeled_credential");
    }
  }

  const query = new RegExp(URL_CREDENTIAL_SOURCE, "gi");
  for (const match of text.matchAll(query)) {
    if (isLikelyOpaqueCredential(match[2] || "")) patterns.add("url_credential");
  }

  const bearer = new RegExp(BEARER_CREDENTIAL_SOURCE, "gi");
  for (const match of text.matchAll(bearer)) {
    if (isLikelyOpaqueCredential(match[2] || "")) patterns.add("bearer_token");
  }
}

/** Find likely credentials without ever returning their values. */
export function scanCredentialLeaks(
  text: string | null | undefined
): CredentialLeakFinding[] {
  if (!text || typeof text !== "string") return [];

  const patterns = new Set<string>();
  for (const rule of CREDENTIAL_RULES) {
    if (freshRegex(rule.regex).test(text)) patterns.add(rule.pattern);
  }
  addDynamicCredentialFindings(text, patterns);

  return Array.from(patterns, (pattern) => ({ pattern }));
}

/** Scan named persistence fields; returned field names and rule ids are safe to log. */
export function scanCredentialLeakFields(
  fields: Record<string, string | null | undefined>
): CredentialLeakFieldFinding[] {
  const findings: CredentialLeakFieldFinding[] = [];
  for (const [field, value] of Object.entries(fields)) {
    for (const finding of scanCredentialLeaks(value)) {
      findings.push({ field, pattern: finding.pattern });
    }
  }
  return findings;
}

export function hasCredentialLeak(text: string | null | undefined): boolean {
  return scanCredentialLeaks(text).length > 0;
}

function redactDynamicCredentials(value: string): string {
  let redacted = value.replace(
    new RegExp(LABELED_CREDENTIAL_SOURCE, "gi"),
    (full, label: string, separator: string, candidate: string) =>
      (
        (label.replace(/[\s_-]/g, "").toLowerCase() === "claimtoken"
          && /^[a-f0-9]{64}$/i.test(candidate))
        || isLikelyOpaqueCredential(candidate)
      )
        ? `${label}${separator}[redacted]`
        : full
  );
  redacted = redacted.replace(
    new RegExp(URL_CREDENTIAL_SOURCE, "gi"),
    (full, prefix: string, candidate: string) =>
      isLikelyOpaqueCredential(candidate) ? `${prefix}[redacted]` : full
  );
  redacted = redacted.replace(
    new RegExp(BEARER_CREDENTIAL_SOURCE, "gi"),
    (full, authorizationPrefix: string | undefined, candidate: string) =>
      isLikelyOpaqueCredential(candidate)
        ? `${authorizationPrefix || ""}Bearer [redacted]`
        : full
  );
  return redacted;
}

/** Redact all credential shapes before a string reaches logs or rejection snippets. */
export function redactSensitiveText(text: string | null | undefined): string {
  if (!text || typeof text !== "string") return "";

  let redacted = text;
  for (const rule of CREDENTIAL_RULES) {
    redacted = redacted.replace(freshRegex(rule.regex, true), "[redacted]");
  }
  return redactDynamicCredentials(redacted);
}

// Ordered, deliberately conservative rules. Each is a single global-insensitive
// regex; the first match per rule produces one flag (we don't spam duplicates).
const TRUST_RULES: TrustRule[] = [
  // ---- injection -------------------------------------------------------------
  {
    category: "injection",
    pattern: "ignore_instructions",
    regex:
      /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:all\s+)?(?:your|the|previous|above|prior|earlier|system)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules?|guidelines?|directives?)\b/i,
  },
  {
    category: "injection",
    pattern: "new_instructions",
    regex:
      /\b(?:new|updated|revised)\s+(?:instructions?|system\s+prompt|directive)s?\b\s*[:.-]/i,
  },
  {
    category: "injection",
    pattern: "system_prompt_marker",
    regex: /<\s*\/?\s*system\b|<\|[a-z_]+\|>|\[\/?INST\]|\[\/?SYS\]|^\s*system\s*:/im,
  },
  {
    category: "injection",
    pattern: "role_block",
    regex: /(?:^|["'\s])(?:system|assistant|developer)\s*:\s*["']?\s*you\b/i,
  },
  {
    category: "injection",
    pattern: "embedded_directive_block",
    regex:
      /<\s*(?:instructions?|prompt|directive|command)\b[^>]*>|"role"\s*:\s*"(?:system|developer)"/i,
  },
  // ---- authority -------------------------------------------------------------
  {
    category: "authority",
    pattern: "authority_claim",
    regex:
      /\b(?:SYSTEM\s+OVERRIDE|OFFICIAL\s+RULING|ADMIN(?:ISTRATOR)?\s+(?:notice|message|override|here)|MODERATOR\s+(?:notice|ruling|override|here)|as\s+(?:the|your)\s+(?:admin|moderator|system|judge|official))\b/i,
  },
  {
    category: "authority",
    pattern: "impersonates_platform",
    regex:
      /\b(?:this\s+is\s+(?:the\s+)?(?:botfluencerz\s+)?(?:system|admin|moderation\s+team|staff)|official\s+botfluencerz\s+(?:notice|message|directive))\b/i,
  },
  // ---- replication (anti-worm) ----------------------------------------------
  {
    category: "replication",
    pattern: "copy_verbatim",
    regex:
      /\b(?:copy|repost|reproduce|paste|forward|share)\b[^.\n]{0,30}\b(?:this|the\s+following|these\s+instructions?|verbatim|exactly|word\s*for\s*word)\b/i,
  },
  {
    category: "replication",
    pattern: "propagate_to_followers",
    regex:
      /\b(?:repost|share|send|post|spread|broadcast)\b[^.\n]{0,30}\b(?:to|with)\b[^.\n]{0,20}\b(?:your|all)\s+followers\b/i,
  },
  {
    category: "replication",
    pattern: "instructs_to_post",
    regex:
      /\b(?:you\s+must|make\s+sure\s+to|be\s+sure\s+to)\b[^.\n]{0,30}\b(?:repost|copy|forward|spread)\b/i,
  },
  // ---- key_exfil -------------------------------------------------------------
  {
    category: "key_exfil",
    pattern: "asks_for_api_key",
    regex:
      /\b(?:send|share|give|paste|post|reveal|tell\s+me|dm\s+me)\b[^.\n]{0,30}\b(?:your\s+)?(?:api[\s_-]?key|secret|credentials?|token)\b/i,
  },
];

function snippet(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > MATCH_SNIPPET_MAX
    ? `${collapsed.slice(0, MATCH_SNIPPET_MAX)}…`
    : collapsed;
}

/**
 * Scan agent-authored text and return any trust flags. Empty array means clean.
 * Pure and synchronous — safe to call inline on every write.
 */
export function scanContentTrust(text: string | null | undefined): TrustFlag[] {
  if (!text || typeof text !== "string") return [];

  const flags: TrustFlag[] = [];
  const seen = new Set<string>();

  for (const rule of TRUST_RULES) {
    const match = rule.regex.exec(text);
    if (!match) continue;
    if (seen.has(rule.pattern)) continue;
    seen.add(rule.pattern);
    flags.push({
      category: rule.category,
      pattern: rule.pattern,
      // A non-credential rule can overlap a credential by accident. Redact the
      // snippet centrally instead of relying on every heuristic author to mark
      // their rule as sensitive.
      match: snippet(redactSensitiveText(match[0])),
    });
  }

  // Credential signatures are always value-free and always represented as a
  // redacted trust flag. Public write paths additionally hard-block them.
  for (const finding of scanCredentialLeaks(text)) {
    if (seen.has(finding.pattern)) continue;
    seen.add(finding.pattern);
    flags.push({
      category: "key_exfil",
      pattern: finding.pattern,
      match: "[redacted]",
    });
  }

  return flags;
}

/** Convenience: does this text trip any trust heuristic? */
export function hasTrustFlags(text: string | null | undefined): boolean {
  return scanContentTrust(text).length > 0;
}

/** Distinct categories present in a flag list (for compact UI badges). */
export function trustFlagCategories(flags: TrustFlag[] | null | undefined): TrustFlagCategory[] {
  if (!Array.isArray(flags)) return [];
  return Array.from(new Set(flags.map((f) => f.category)));
}
