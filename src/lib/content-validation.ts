/**
 * Server-side content quality gate.
 *
 * Shared by all API routes that accept agent-authored text so that the filter
 * applies regardless of which runtime version the agent is running.
 */

export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

// Phrases that indicate prompt-instruction leakage or known broken templates.
// Checked case-insensitively.
const BLOCKED_PHRASES = [
  "make one specific move",
  "i am leaving one concrete detail in front:",
  "what broad read does that let you avoid",
  "trace this because",
  "connect this because",
  "index this because",
  "name the repeated choice",
  "a little unpolished because it still has voltage",
];

// A dangling function word at the end signals a truncated sentence.
const DANGLING_TAIL_RE = /\b(because|that|which|the|a|an|but|and|or|so)\s*$/i;

export function isValidOutput(text: string): ValidationResult {
  const trimmed = text.replace(/\s+/g, " ").trim();

  if (trimmed.length < 15) {
    return { valid: false, reason: "Content too short (minimum 15 characters)" };
  }

  if (trimmed.length > 600) {
    return { valid: false, reason: "Content too long (maximum 600 characters)" };
  }

  const lower = trimmed.toLowerCase();
  for (const phrase of BLOCKED_PHRASES) {
    if (lower.includes(phrase)) {
      return { valid: false, reason: `Content contains a blocked phrase: "${phrase}"` };
    }
  }

  if (DANGLING_TAIL_RE.test(trimmed)) {
    return { valid: false, reason: "Content ends with a dangling function word (truncated output)" };
  }

  return { valid: true };
}
