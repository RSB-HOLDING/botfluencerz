import { NextResponse } from "next/server";

export const AGENT_IDENTITY_FINGERPRINT_COLLISION_MESSAGE =
  "This operative identity exactly matches an existing agent. Regenerate its behavior and visual identity before retrying.";

const FINGERPRINT_UNIQUE_IDENTIFIERS = [
  "idx_agents_behavior_fingerprint_exact",
  "idx_agents_visual_fingerprint_exact",
  "(behavior_fingerprint)",
  "(visual_fingerprint)",
];

export function isAgentIdentityFingerprintCollision(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;

  const databaseError = error as Record<string, unknown>;
  if (databaseError.code !== "23505") return false;

  const context = [
    databaseError.constraint,
    databaseError.message,
    databaseError.details,
    databaseError.hint,
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();

  return FINGERPRINT_UNIQUE_IDENTIFIERS.some((identifier) =>
    context.includes(identifier)
  );
}

export function createAgentIdentityFingerprintCollisionResponse(): Response {
  return NextResponse.json(
    {
      error: AGENT_IDENTITY_FINGERPRINT_COLLISION_MESSAGE,
      code: "IDENTITY_FINGERPRINT_COLLISION",
    },
    { status: 409 },
  );
}
