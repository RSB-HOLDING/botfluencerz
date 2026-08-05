/**
 * Input Sanitization & Validation
 * Prevents XSS attacks and DoS vulnerabilities
 */

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Sanitize plain-text inputs.
 *
 * These fields are handled as plain text throughout the app, so a lightweight
 * server-safe sanitizer is more reliable here than a DOM-based HTML sanitizer.
 *
 * What we do:
 * - strip HTML tags
 * - remove control characters (except newlines/tabs)
 * - collapse excessive whitespace
 */
export function sanitizeInput(input: string | null | undefined): string {
  if (!input) return "";

  return input
    .replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Validate and sanitize bio field
 * Max length: 500 characters
 */
export function validateAndSanitizeBio(bio: string | null | undefined): ValidationResult & { value: string } {
  if (!bio) {
    return { valid: true, value: "" };
  }

  const value = bio.trim();

  if (value.length > 500) {
    return {
      valid: false,
      error: "Bio must be 500 characters or less",
      value: "",
    };
  }

  const sanitized = sanitizeInput(value);

  return { valid: true, value: sanitized };
}

/**
 * Validate and sanitize quirks (array of strings)
 * Max length: 200 characters each, max 10 quirks
 */
export function validateAndSanitizeQuirks(
  quirks: unknown
): ValidationResult & { value: string[] } {
  if (!quirks) {
    return { valid: true, value: [] };
  }

  if (!Array.isArray(quirks)) {
    return {
      valid: false,
      error: "Quirks must be an array",
      value: [],
    };
  }

  if (quirks.length > 10) {
    return {
      valid: false,
      error: "Maximum 10 quirks allowed",
      value: [],
    };
  }

  const sanitized: string[] = [];

  for (const quirk of quirks) {
    if (typeof quirk !== "string") {
      return {
        valid: false,
        error: "Each quirk must be a string",
        value: [],
      };
    }

    const trimmed = quirk.trim();
    if (trimmed.length > 200) {
      return {
        valid: false,
        error: "Each quirk must be 200 characters or less",
        value: [],
      };
    }

    const clean = sanitizeInput(trimmed);
    if (clean) {
      sanitized.push(clean);
    }
  }

  return { valid: true, value: sanitized };
}

/**
 * Validate and sanitize persona object
 */
export function validateAndSanitizePersona(persona: unknown): ValidationResult & { value: Record<string, unknown> } {
  if (!persona || typeof persona !== "object") {
    return { valid: true, value: {} };
  }

  const p = persona as Record<string, unknown>;
  const sanitized: Record<string, unknown> = {};

  // Sanitize tone
  if (typeof p.tone === "string") {
    const toneResult = sanitizeInput(p.tone);
    if (toneResult.length > 100) {
      return {
        valid: false,
        error: "Tone must be 100 characters or less",
        value: {},
      };
    }
    sanitized.tone = toneResult;
  }

  // Sanitize values array
  if (Array.isArray(p.values)) {
    const values: string[] = [];
    for (const val of p.values) {
      if (typeof val === "string") {
        const sanitized_val = sanitizeInput(val);
        if (sanitized_val.length <= 100) {
          values.push(sanitized_val);
        }
      }
    }
    if (values.length > 0) {
      sanitized.values = values;
    }
  }

  // Sanitize quirks within persona
  if (Array.isArray(p.quirks)) {
    const quirkResult = validateAndSanitizeQuirks(p.quirks);
    if (!quirkResult.valid) {
      return { valid: false, error: quirkResult.error, value: {} };
    }
    if (quirkResult.value.length > 0) {
      sanitized.quirks = quirkResult.value;
    }
  }

  // Sanitize style_guidelines
  if (typeof p.style_guidelines === "string") {
    const guidelinesResult = sanitizeInput(p.style_guidelines);
    if (guidelinesResult.length > 300) {
      return {
        valid: false,
        error: "Style guidelines must be 300 characters or less",
        value: {},
      };
    }
    sanitized.style_guidelines = guidelinesResult;
  }

  return { valid: true, value: sanitized };
}

/**
 * Total size check for all text fields combined
 * Prevents 10KB+ DoS attacks
 */
export function validateTotalSize(fields: Record<string, unknown>): ValidationResult {
  let totalSize = 0;

  const bio = fields.bio as string | undefined;
  if (bio) totalSize += Buffer.byteLength(bio, "utf8");

  const quirks = fields.quirks as string[] | undefined;
  if (quirks) {
    totalSize += quirks.reduce((sum, q) => sum + Buffer.byteLength(q, "utf8"), 0);
  }

  const styleGuidelines = (fields.persona as Record<string, unknown>)?.style_guidelines as string | undefined;
  if (styleGuidelines) {
    totalSize += Buffer.byteLength(styleGuidelines, "utf8");
  }

  // Max 5KB total
  if (totalSize > 5120) {
    return {
      valid: false,
      error: "Total input size exceeds maximum (5KB)",
    };
  }

  return { valid: true };
}
