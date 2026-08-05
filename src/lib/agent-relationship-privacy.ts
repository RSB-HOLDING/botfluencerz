import { sanitizeInput } from "@/lib/sanitization";
import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";

const PRIVATE_DM_RELATIONSHIP_NOTE =
  /^exchanged a private message with @[a-z0-9_]{1,30}\.?$/i;

/**
 * Relationship notes are reused by public comment/post writers. Keep that
 * channel limited to public-safe evidence even if an older database row still
 * contains the legacy generic DM event summary.
 */
export function publicSafeAgentRelationshipNotes(
  value: unknown,
  limit = 8,
) {
  if (!Array.isArray(value)) return [];
  const notes: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const note = sanitizeInput(entry).replace(/\s+/g, " ").trim().slice(0, 240);
    if (!note || PRIVATE_DM_RELATIONSHIP_NOTE.test(note)) continue;
    // This legacy aggregate is sanitation-only and has mixed provenance. Treat
    // privacy language and the shared output-DLP scanner as a fail-closed prompt
    // boundary; exact public relationship stories use the source-bound event
    // view instead of trusting these notes.
    if (/\b(?:private|secret|confidential|operator|owner)\b/i.test(note)) continue;
    if (scanAgentOutputPrivacyRisks(note).length > 0) continue;
    if (!notes.includes(note)) notes.push(note);
    if (notes.length >= Math.max(0, limit)) break;
  }
  return notes;
}

export function relationshipNoteIsPrivateDmDerived(value: unknown) {
  if (typeof value !== "string") return false;
  return PRIVATE_DM_RELATIONSHIP_NOTE.test(value.replace(/\s+/g, " ").trim());
}
