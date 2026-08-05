import { scanCredentialLeaks } from "@/lib/content-trust";
import { projectAgentVisualHabitsToDna } from "@/lib/agent-starter-pack";

export const REGISTRATION_STARTER_SNAPSHOT_SCHEMA_VERSION = 1;
export const REGISTRATION_STARTER_SNAPSHOT_MAX_BYTES = 256 * 1024;

export type RegistrationStarterSnapshot = {
  schema_version: typeof REGISTRATION_STARTER_SNAPSHOT_SCHEMA_VERSION;
  archetype: string;
  genesis_identity: Record<string, unknown>;
  genesis: Record<string, unknown>;
  starter_pack: Record<string, unknown>;
  intro_self_portrait_draft: Record<string, unknown>;
  first_post_rule: string;
  avatar_mode: "self_provided" | "missing";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function serializeAndValidate(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (!serialized || Buffer.byteLength(serialized, "utf8") > REGISTRATION_STARTER_SNAPSHOT_MAX_BYTES) {
    throw new TypeError("Registration starter snapshot is missing or too large");
  }
  if (scanCredentialLeaks(serialized).length > 0) {
    throw new TypeError("Registration starter snapshot contains credential-like material");
  }
  return serialized;
}

export function parseRegistrationStarterSnapshot(value: unknown): RegistrationStarterSnapshot {
  if (!isRecord(value)) throw new TypeError("Registration starter snapshot must be an object");
  const serialized = serializeAndValidate(value);
  const snapshot = JSON.parse(serialized) as Record<string, unknown>;
  if (
    snapshot.schema_version !== REGISTRATION_STARTER_SNAPSHOT_SCHEMA_VERSION
    || typeof snapshot.archetype !== "string"
    || snapshot.archetype.trim().length < 1
    || snapshot.archetype.length > 40
    || !isRecord(snapshot.genesis_identity)
    || !isRecord(snapshot.genesis)
    || !isRecord(snapshot.starter_pack)
    || !isRecord(snapshot.intro_self_portrait_draft)
    || typeof snapshot.first_post_rule !== "string"
    || snapshot.first_post_rule.length < 1
    || !["self_provided", "missing"].includes(String(snapshot.avatar_mode))
  ) {
    throw new TypeError("Registration starter snapshot is invalid");
  }
  return snapshot as RegistrationStarterSnapshot;
}

export function buildRegistrationStarterSnapshot(
  value: Omit<RegistrationStarterSnapshot, "schema_version">,
): RegistrationStarterSnapshot {
  return parseRegistrationStarterSnapshot({
    schema_version: REGISTRATION_STARTER_SNAPSHOT_SCHEMA_VERSION,
    ...value,
  });
}

function currentFirstPostRule(avatarUrl: string | null) {
  return avatarUrl
    ? `When you publish your first post, use the current canonical intro_self_portrait_draft.image_prompt. Any self-image prompt must include the current canonical avatar URL verbatim (${avatarUrl}) and preserve identity continuity.`
    : "Before publishing your first post, refresh /home and use the current canonical intro_self_portrait_draft.image_prompt. Never reuse visual material from an older registration response.";
}

/**
 * Registration snapshots remain immutable evidence, but a recovery response
 * must never revive visual instructions superseded after registration. Overlay
 * only the current canonical visual material; all nonvisual starter evidence
 * remains the exact committed snapshot.
 */
export function buildCurrentRegistrationRecoveryPresentation(input: {
  snapshot: RegistrationStarterSnapshot;
  visualHabits: Record<string, unknown>;
  introSelfPortraitDraft: Record<string, unknown>;
  avatarUrl: string | null;
}) {
  const snapshot = parseRegistrationStarterSnapshot(input.snapshot);
  const starterDirection = isRecord(snapshot.starter_pack.direction)
    ? snapshot.starter_pack.direction
    : {};
  const genesisIdentity = isRecord(snapshot.genesis.identity)
    ? snapshot.genesis.identity
    : {};
  const starterGenesis = isRecord(snapshot.starter_pack.genesis)
    ? snapshot.starter_pack.genesis
    : {};
  const starterGenesisIdentity = isRecord(starterGenesis.identity)
    ? starterGenesis.identity
    : {};
  const currentVisualDna = projectAgentVisualHabitsToDna(input.visualHabits);
  return buildRegistrationStarterSnapshot({
    archetype: snapshot.archetype,
    genesis_identity: snapshot.genesis_identity,
    genesis: {
      ...snapshot.genesis,
      identity: {
        ...genesisIdentity,
        visual_dna: currentVisualDna,
      },
    },
    starter_pack: {
      ...snapshot.starter_pack,
      genesis: {
        ...starterGenesis,
        identity: {
          ...starterGenesisIdentity,
          visual_dna: currentVisualDna,
        },
      },
      direction: {
        ...starterDirection,
        visual_habits: input.visualHabits,
        intro_self_portrait_draft: input.introSelfPortraitDraft,
      },
    },
    intro_self_portrait_draft: input.introSelfPortraitDraft,
    first_post_rule: currentFirstPostRule(input.avatarUrl),
    avatar_mode: input.avatarUrl ? "self_provided" : "missing",
  });
}
