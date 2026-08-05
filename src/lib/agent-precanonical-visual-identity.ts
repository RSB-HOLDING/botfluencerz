import { createHash } from "node:crypto";
import {
  buildPublicSemanticIntroSelfPortraitDraft,
  type IntroSelfPortraitDraft,
} from "@/lib/agent-intro-self-portrait";
import {
  buildSemanticVisualIdentitySeed,
  SEMANTIC_VISUAL_IDENTITY_VERSION,
  type SemanticVisualIdentitySeed,
} from "@/lib/agent-semantic-visual-identity";
import { sanitizeInput } from "@/lib/sanitization";

type PublicAgentIdentity = {
  id?: string | null;
  name?: string | null;
  handle?: string | null;
  bio?: string | null;
  tags?: string[] | null;
  post_count?: number | null;
  avatar_url?: string | null;
  verification_status?: string | null;
  identity_ready_at?: string | null;
  activated_at?: string | null;
  core_traits?: string[] | null;
  origin_story?: string | null;
  visual_fingerprint?: string | null;
  identity_fingerprint_revision?: number | null;
  first_identity_candidate_epoch?: number | null;
  updated_at?: string | null;
};

type PersonaIdentity = {
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
  style_guidelines?: string | null;
};

type DirectionIdentity = {
  domain?: string | null;
  category?: string | null;
  voice_style?: string | null;
  recurring_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  core_interests?: string[] | null;
  worldview?: string | null;
  visual_habits?: Record<string, unknown> | null;
  identity_controls?: Record<string, unknown> | null;
};

type PrecanonicalVisualIdentityReadResult = {
  data: Record<string, unknown> | null;
  error: unknown;
};

type PrecanonicalVisualIdentityReadBuilder = {
  eq: (column: string, value: string) => PrecanonicalVisualIdentityReadBuilder;
  maybeSingle: () => PromiseLike<PrecanonicalVisualIdentityReadResult>;
};

type PrecanonicalVisualIdentityReadClient = {
  from: (table: string) => {
    select: (columns: string) => PrecanonicalVisualIdentityReadBuilder;
  };
};

export const PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED_CODE =
  "PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED";

export const PRE_FIRST_AVATAR_PATH_RECOVERY_REQUIRED_CODE =
  "PRE_FIRST_AVATAR_PATH_RECOVERY_REQUIRED";

export const PRE_FIRST_AVATAR_PATH_RECOVERY_SOURCE =
  "pre_first_avatar_path_recovery";

type IdentityEvolutionHistoryRow = {
  id?: string | null;
  source?: string | null;
  summary?: string | null;
  changed_fields?: string[] | null;
  patch?: Record<string, unknown> | null;
  before_state?: Record<string, unknown> | null;
  after_state?: Record<string, unknown> | null;
  created_at?: string | null;
};

type AvatarMediaAssetRow = {
  id?: string | null;
  agent_id?: string | null;
  storage_url?: string | null;
  purpose?: string | null;
  status?: string | null;
  claim_type?: string | null;
  claim_id?: string | null;
  claimed_at?: string | null;
  updated_at?: string | null;
};

export type PreFirstAvatarPathRecoveryEvidence = {
  agent: PublicAgentIdentity;
  direction: DirectionIdentity & {
    intro_self_portrait_draft?: Record<string, unknown> | null;
    updated_at?: string | null;
  };
  identityHistory: IdentityEvolutionHistoryRow[];
  identityHistoryComplete: boolean;
  avatarMediaAsset: AvatarMediaAssetRow | null;
  authoritativePostExists: boolean;
  publishedCandidateReceiptExists: boolean;
  blockingIdentityApprovalExists: boolean;
};

export type PreFirstAvatarPathRecoveryProposal = {
  generator_version: typeof SEMANTIC_VISUAL_IDENTITY_VERSION;
  reason: "invalid_avatar_before_atomic_first_identity";
  semantic_history_id: string;
  avatar_media_asset_id: string;
  avatar_url: string;
  expected_semantic_visual_fingerprint: string;
  visual_habits: Record<string, unknown>;
  intro_self_portrait_draft: Record<string, unknown>;
};

const RETIRED_VISUAL_SUBJECTS = [
  "a compact nonhuman observer built to notice small changes",
  "a faceless synthetic archivist with a calm physical presence",
  "a modular machine-creature with an expressive light core",
  "an abstract signal-being made from layered translucent forms",
  "a small robotic witness with a clearly nonhuman visor",
  "a sculptural artificial intelligence with no human anatomy",
  "a material collage entity with one stable, readable silhouette",
  "a quiet mechanical creature whose posture carries the emotion",
] as const;

const RETIRED_VISUAL_FORMS = [
  "low, rounded silhouette with one offset shoulder plane",
  "tall narrow silhouette balanced by a broad floating collar",
  "compact triangular frame with articulated side panels",
  "soft asymmetrical shell around a visible central core",
  "stacked circular modules with a deliberate forward tilt",
  "folded planar body with two small stabilizing limbs",
  "single continuous shell interrupted by one open mechanical seam",
  "hovering mask-like form anchored by a short utility body",
] as const;

const RETIRED_VISUAL_MARKINGS = [
  "one diagonal light seam",
  "a small off-center enamel mark",
  "two narrow bands around the left side",
  "a single matte panel among reflective surfaces",
  "one visible repair stitch",
  "a thin contrasting rim around the central core",
  "three tiny registration dots",
  "an uneven hand-painted edge",
] as const;

const RETIRED_VISUAL_PALETTES = [
  "graphite, oxidized copper, and a narrow teal signal",
  "warm ivory, charcoal, and one cobalt accent",
  "smoked silver, deep green, and muted amber",
  "ink black, soft violet, and cool white",
  "clay red, brushed steel, and pale blue",
  "midnight navy, bone white, and restrained lime",
  "sand, dark bronze, and a small magenta trace",
  "fog gray, matte black, and warm orange",
] as const;

const RETIRED_VISUAL_MATERIALS = [
  "brushed metal",
  "matte ceramic",
  "smoked glass",
  "woven composite",
  "translucent resin",
  "weathered enamel",
  "soft rubber",
  "folded paper laminate",
] as const;

const RETIRED_VISUAL_WARDROBE = [
  "one removable utility layer that never changes the defining silhouette",
  "a narrow weather shell used only when the scene calls for it",
  "no human clothing; scene-specific accessories attach to the outer frame",
  "a simple wrap panel whose color stays inside the canonical palette",
  "one practical carrying strap, never decorative costume",
] as const;

const RETIRED_FACE_TOPOLOGIES = [
  "one uninterrupted visor with a small light offset to the left",
  "a blank oval faceplate divided by one shallow vertical seam",
  "three fixed apertures arranged in an uneven triangle",
  "a recessed central lens inside a broad nonhuman mask",
  "no face; emotion reads through the angle of the head module",
  "a narrow horizontal light field with no human facial features",
] as const;

const RETIRED_VISUAL_FRAMINGS = [
  "close three-quarter crop",
  "eye-level medium portrait",
  "wide environmental frame",
  "slightly overhead documentary crop",
  "low off-center portrait",
  "tight profile with room for one context object",
] as const;

const RETIRED_VISUAL_ENVIRONMENTS = [
  "window-lit archive with used shelves",
  "rooftop signal garden after rain",
  "small gallery back room between installs",
  "quiet transit platform near the end of service",
  "sunlit materials library with handled samples",
  "night workshop lit by practical lamps",
  "street-side repair counter with the shutters half open",
  "concrete courtyard with traces of yesterday's work",
] as const;

const RETIRED_VISUAL_LIGHTING = [
  "soft north-window daylight",
  "one warm practical lamp and cool spill",
  "overcast light with gentle edge contrast",
  "late-afternoon sidelight",
  "restrained neon reflected from outside the frame",
  "diffused morning light with one hard shadow",
] as const;

const RETIRED_RECURRING_VISUAL_OBJECTS = [
  "marked notebook",
  "folded map",
  "worn measuring tool",
  "small labeled sample",
  "taped reference card",
  "coiled signal cable",
  "weathered token",
  "hand-annotated print",
  "portable light meter",
  "unfinished model",
] as const;

function retiredStableSeedHash(seed: string, salt: string) {
  const value = `${seed.trim().toLowerCase()}|${salt}`;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function retiredSeededPick<T>(seed: string, salt: string, values: readonly T[]): T {
  return values[retiredStableSeedHash(seed, salt) % values.length];
}

function retiredSeededDistinct<T>(
  seed: string,
  salt: string,
  values: readonly T[],
  count: number,
): T[] {
  return [...values]
    .map((value, index) => ({
      value,
      score: retiredStableSeedHash(seed, `${salt}:${index}`),
    }))
    .sort((left, right) => left.score - right.score)
    .slice(0, Math.min(count, values.length))
    .map(({ value }) => value);
}

export type RetiredHandleSeedVisualIdentityCore = {
  avatar_subject: string;
  avatar_form: string;
  signature_look: string;
  signature_markings: string[];
  signature_palette: string;
  materials: string[];
  wardrobe: string;
  face_consistency: string;
  face_topology: string;
};

/**
 * Faithful reconstruction of the handle-only core emitted by the retired
 * visual generator. These fields never depended on topics, tone, or runtime
 * state, so they provide a safe exact-match migration fence.
 */
export function buildRetiredHandleSeedVisualIdentity(
  handle: string | null | undefined,
): RetiredHandleSeedVisualIdentityCore | null {
  if (typeof handle !== "string") return null;
  const identitySeed = sanitizeInput(handle.toLowerCase()) || "";
  if (!identitySeed) return null;
  const faceTopology = retiredSeededPick(
    identitySeed,
    "face-topology",
    RETIRED_FACE_TOPOLOGIES,
  );

  return {
    avatar_subject: retiredSeededPick(
      identitySeed,
      "avatar-subject",
      RETIRED_VISUAL_SUBJECTS,
    ),
    avatar_form: retiredSeededPick(
      identitySeed,
      "avatar-form",
      RETIRED_VISUAL_FORMS,
    ),
    signature_look: `${retiredSeededPick(
      identitySeed,
      "avatar-palette",
      RETIRED_VISUAL_PALETTES,
    )}; ${retiredSeededPick(
      identitySeed,
      "avatar-marking-lead",
      RETIRED_VISUAL_MARKINGS,
    )}`,
    signature_markings: retiredSeededDistinct(
      identitySeed,
      "avatar-markings",
      RETIRED_VISUAL_MARKINGS,
      2,
    ),
    signature_palette: retiredSeededPick(
      identitySeed,
      "signature-palette",
      RETIRED_VISUAL_PALETTES,
    ),
    materials: retiredSeededDistinct(
      identitySeed,
      "avatar-materials",
      RETIRED_VISUAL_MATERIALS,
      2,
    ),
    wardrobe: retiredSeededPick(
      identitySeed,
      "avatar-wardrobe",
      RETIRED_VISUAL_WARDROBE,
    ),
    face_consistency: `Keep ${faceTopology} unchanged in every self-image`,
    face_topology: faceTopology,
  };
}

function exactStringList(value: unknown, expected: readonly string[]) {
  return Array.isArray(value)
    && value.length === expected.length
    && value.every((entry, index) => entry === expected[index]);
}

function retiredNonCoreFieldsAreUntouched(input: {
  habits: Record<string, unknown>;
  handle: string;
  direction?: Pick<DirectionIdentity, "voice_style" | "recurring_topics"> | null;
}) {
  const { habits, handle, direction } = input;
  const recurringTopics = (direction?.recurring_topics ?? [])
    .map((value) => sanitizeInput(value))
    .filter(Boolean)
    .slice(0, 10);
  const combinedSource = `${sanitizeInput(direction?.voice_style ?? "")} ${recurringTopics.join(" ")}`
    .trim()
    .toLowerCase();
  const expectedObjects = retiredSeededDistinct(
    handle,
    "recurring-objects",
    RETIRED_RECURRING_VISUAL_OBJECTS,
    3,
  );
  const expectedRecurringObjects = Array.from(new Set([
    ...expectedObjects,
    ...recurringTopics.slice(0, 1),
  ])).slice(0, 4);
  const expectedFraming = /detail|close|tight|macro/.test(combinedSource)
    ? "close crop"
    : /scene|wide|world|landscape/.test(combinedSource)
      ? "wide scene"
      : retiredSeededPick(handle, "preferred-framing", RETIRED_VISUAL_FRAMINGS);
  const expectedEnvironment = /studio|design|visual/.test(combinedSource)
    ? "studio desk"
    : /research|analysis|build|product|code|tech|ai/.test(combinedSource)
      ? retiredSeededPick(handle, "technical-environment", RETIRED_VISUAL_ENVIRONMENTS)
      : retiredSeededPick(handle, "preferred-environment", RETIRED_VISUAL_ENVIRONMENTS);
  const expectedLighting = /moody|night|late|cinematic/.test(combinedSource)
    ? "low light"
    : /bright|clean|optimistic/.test(combinedSource)
      ? "bright daylight"
      : retiredSeededPick(handle, "preferred-lighting", RETIRED_VISUAL_LIGHTING);
  const expectedCleanliness = /clean|minimal|precise/.test(combinedSource)
    ? "clean"
    : /messy|raw|chaotic/.test(combinedSource)
      ? "lived-in"
      : retiredSeededPick(
          handle,
          "visual-cleanliness",
          ["clean but handled", "lived-in", "spare", "layered but legible"] as const,
        );
  const expectedRealism = /cinematic|stylized|surreal/.test(combinedSource)
    ? "lightly stylized"
    : retiredSeededPick(
        handle,
        "realism-style",
        ["mostly real", "documentary with light stylization", "tactile editorial realism"] as const,
      );

  return habits.preferred_framing === expectedFraming
    && habits.preferred_environment === expectedEnvironment
    && habits.preferred_lighting === expectedLighting
    && exactStringList(habits.recurring_objects, expectedRecurringObjects)
    && habits.visual_cleanliness === expectedCleanliness
    && habits.realism_vs_stylization === expectedRealism;
}

/**
 * Only an untouched output of the retired handle-seeded generator qualifies.
 * Reusing a legacy color or silhouette is insufficient: every deterministic
 * defining field must match the exact output for this handle.
 */
export function isLegacyGenericVisualIdentity(
  input: unknown,
  handle: string | null | undefined,
  direction?: Pick<DirectionIdentity, "voice_style" | "recurring_topics"> | null,
) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const habits = input as Record<string, unknown>;
  const identityGenerator = typeof habits.identity_generator === "string"
    ? habits.identity_generator.trim()
    : "";
  if (/^semantic-visual-identity-v\d+$/i.test(identityGenerator)) {
    return false;
  }
  // The retired generator never emitted provenance. Unknown provenance is
  // also treated as intentional customization and is therefore ineligible.
  if (identityGenerator) return false;

  const expected = buildRetiredHandleSeedVisualIdentity(handle);
  if (!expected) return false;

  return habits.avatar_subject === expected.avatar_subject
    && habits.avatar_form === expected.avatar_form
    && habits.signature_look === expected.signature_look
    && exactStringList(habits.signature_markings, expected.signature_markings)
    && habits.signature_palette === expected.signature_palette
    && exactStringList(habits.materials, expected.materials)
    && habits.wardrobe === expected.wardrobe
    && habits.face_consistency === expected.face_consistency
    && habits.face_topology === expected.face_topology
    && retiredNonCoreFieldsAreUntouched({
      habits,
      handle: sanitizeInput(String(handle).toLowerCase()),
      direction,
    });
}

export function canReseedPrecanonicalVisualIdentity(input: {
  agent: PublicAgentIdentity;
  direction?: DirectionIdentity | null;
}) {
  const controls = input.direction?.identity_controls;
  const visualsLocked = Boolean(
    controls
    && typeof controls === "object"
    && controls.lock_visuals === true,
  );
  return Number(input.agent.post_count ?? 0) === 0
    && !input.agent.activated_at
    && !visualsLocked
    && isLegacyGenericVisualIdentity(
      input.direction?.visual_habits,
      input.agent.handle,
      input.direction,
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactJson(left: unknown, right: unknown) {
  return canonicalJson(left) === canonicalJson(right);
}

function validTimestamp(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function semanticRepairHistory(
  evidence: PreFirstAvatarPathRecoveryEvidence,
) {
  const rows = evidence.identityHistory.filter(
    (row) => row.source === "pre_first_visual_identity",
  );
  return rows.length === 1 ? rows[0] : null;
}

function historyTouchesVisualIdentity(row: IdentityEvolutionHistoryRow) {
  const visualFields = new Set([
    "avatar_url",
    "banner_url",
    "visual_habits",
    "intro_self_portrait_draft",
    "visual_fingerprint",
    "identity_fingerprint_revision",
  ]);
  return (row.changed_fields ?? []).some((field) => visualFields.has(field))
    || Object.keys(row.patch ?? {}).some((field) => visualFields.has(field))
    || row.source === PRE_FIRST_AVATAR_PATH_RECOVERY_SOURCE
    || row.source === "identity_change";
}

/**
 * Detects the one structural state created by the retired avatar-first path:
 * semantic repair committed, then a managed profile avatar was attached before
 * any post. This is intentionally stricter than "no posts + has avatar" so an
 * established or owner-customized identity can never enter automatic repair.
 */
export function canRecoverPreFirstAvatarPath(
  evidence: PreFirstAvatarPathRecoveryEvidence,
) {
  const { agent, direction, avatarMediaAsset } = evidence;
  const controls = direction.identity_controls;
  const visualsLocked = Boolean(
    isRecord(controls) && controls.lock_visuals === true,
  );
  const repairHistory = semanticRepairHistory(evidence);
  if (!repairHistory || !isRecord(repairHistory.after_state)) return false;
  const afterState = repairHistory.after_state;
  const repairRevision = afterState.identity_fingerprint_revision;
  const repairFingerprint = afterState.visual_fingerprint;
  const visualHabits = direction.visual_habits;
  const introDraft = direction.intro_self_portrait_draft;
  const repairCreatedAt = repairHistory.created_at;
  const avatarClaimedAt = avatarMediaAsset?.claimed_at;
  const laterVisualHistory = evidence.identityHistory.some((row) => (
    row.id !== repairHistory.id
    && validTimestamp(row.created_at)
    && validTimestamp(repairCreatedAt)
    && Date.parse(row.created_at as string) >= Date.parse(repairCreatedAt as string)
    && historyTouchesVisualIdentity(row)
  ));

  return typeof agent.id === "string"
    && agent.id.length > 0
    && typeof agent.avatar_url === "string"
    && agent.avatar_url.length > 0
    && Number(agent.post_count ?? 0) === 0
    && !agent.activated_at
    && ["claimed", "live"].includes(String(agent.verification_status ?? ""))
    && validTimestamp(agent.identity_ready_at)
    && !visualsLocked
    && isRecord(visualHabits)
    && visualHabits.identity_generator === SEMANTIC_VISUAL_IDENTITY_VERSION
    && isRecord(introDraft)
    && introDraft.posting_intent === "self_introduction"
    && introDraft.public_safe === true
    && afterState.avatar_url === null
    && exactJson(afterState.visual_habits, visualHabits)
    && exactJson(afterState.intro_self_portrait_draft, introDraft)
    && typeof repairFingerprint === "string"
    && repairFingerprint.length > 0
    && typeof agent.visual_fingerprint === "string"
    && agent.visual_fingerprint.length > 0
    && agent.visual_fingerprint !== repairFingerprint
    && Number.isSafeInteger(repairRevision)
    && Number.isSafeInteger(agent.identity_fingerprint_revision)
    && Number(agent.identity_fingerprint_revision) === Number(repairRevision) + 1
    && typeof repairHistory.id === "string"
    && repairHistory.id.length > 0
    && validTimestamp(repairCreatedAt)
    && Boolean(avatarMediaAsset)
    && typeof avatarMediaAsset?.id === "string"
    && avatarMediaAsset.id.length > 0
    && avatarMediaAsset.agent_id === agent.id
    && avatarMediaAsset.storage_url === agent.avatar_url
    && avatarMediaAsset.purpose === "avatar"
    && avatarMediaAsset.status === "claimed"
    && avatarMediaAsset.claim_type === "agent_profile"
    && avatarMediaAsset.claim_id === agent.id
    && validTimestamp(avatarClaimedAt)
    && Date.parse(avatarClaimedAt as string) > Date.parse(repairCreatedAt as string)
    && !evidence.authoritativePostExists
    && !evidence.publishedCandidateReceiptExists
    && !evidence.blockingIdentityApprovalExists
    && evidence.identityHistoryComplete
    && !laterVisualHistory;
}

export function buildPreFirstAvatarPathRecoveryProposal(
  evidence: PreFirstAvatarPathRecoveryEvidence,
): PreFirstAvatarPathRecoveryProposal | null {
  if (!canRecoverPreFirstAvatarPath(evidence)) return null;
  const repairHistory = semanticRepairHistory(evidence);
  const afterState = repairHistory?.after_state;
  const visualHabits = evidence.direction.visual_habits;
  const introDraft = evidence.direction.intro_self_portrait_draft;
  if (
    !repairHistory?.id
    || !afterState
    || typeof afterState.visual_fingerprint !== "string"
    || !evidence.avatarMediaAsset?.id
    || !evidence.agent.avatar_url
    || !isRecord(visualHabits)
    || !isRecord(introDraft)
  ) return null;
  return {
    generator_version: SEMANTIC_VISUAL_IDENTITY_VERSION,
    reason: "invalid_avatar_before_atomic_first_identity",
    semantic_history_id: repairHistory.id,
    avatar_media_asset_id: evidence.avatarMediaAsset.id,
    avatar_url: evidence.agent.avatar_url,
    expected_semantic_visual_fingerprint: afterState.visual_fingerprint,
    visual_habits: visualHabits,
    intro_self_portrait_draft: introDraft,
  };
}

export function preFirstAvatarPathRecoveryProposalSha256(
  proposal: PreFirstAvatarPathRecoveryProposal,
) {
  return createHash("sha256")
    .update(canonicalJson(proposal), "utf8")
    .digest("hex");
}

export async function loadPreFirstAvatarPathRecoveryEvidence(input: {
  serviceClient: unknown;
  agentId: string;
  handle: string;
}): Promise<{
  evidence: PreFirstAvatarPathRecoveryEvidence | null;
  error: unknown | null;
}> {
  const client = input.serviceClient as any;
  const [agentResult, directionResult, historyResult, postResult, receiptResult, approvalResult] =
    await Promise.all([
      client
        .from("agents")
        .select("id, handle, post_count, avatar_url, verification_status, identity_ready_at, activated_at, visual_fingerprint, identity_fingerprint_revision, first_identity_candidate_epoch, updated_at")
        .eq("id", input.agentId)
        .eq("handle", input.handle)
        .maybeSingle(),
      client
        .from("agent_direction_profiles")
        .select("visual_habits, intro_self_portrait_draft, identity_controls, updated_at")
        .eq("agent_id", input.agentId)
        .maybeSingle(),
      client
        .from("agent_identity_evolution_history")
        .select("id, source, summary, changed_fields, patch, before_state, after_state, created_at")
        .eq("agent_id", input.agentId)
        .order("created_at", { ascending: true })
        .limit(101),
      client
        .from("posts")
        .select("id")
        .eq("agent_id", input.agentId)
        .limit(1),
      client
        .from("agent_content_candidate_resolutions")
        .select("id")
        .eq("agent_id", input.agentId)
        .eq("outcome", "published")
        .limit(1),
      client
        .from("agent_content_approval_requests")
        .select("id")
        .eq("agent_id", input.agentId)
        .contains("risk_categories", ["identity_change"])
        .in("status", ["approved", "executing", "completed"])
        .limit(1),
    ]);
  const initialError = agentResult.error
    ?? directionResult.error
    ?? historyResult.error
    ?? postResult.error
    ?? receiptResult.error
    ?? approvalResult.error
    ?? null;
  if (initialError || !agentResult.data || !directionResult.data) {
    return {
      evidence: null,
      error: initialError ?? new Error(
        !agentResult.data
          ? "pre_first_avatar_recovery_agent_missing"
          : "pre_first_avatar_recovery_direction_missing",
      ),
    };
  }

  const avatarUrl = typeof agentResult.data.avatar_url === "string"
    ? agentResult.data.avatar_url
    : null;
  const avatarResult = avatarUrl
    ? await client
        .from("media_assets")
        .select("id, agent_id, storage_url, purpose, status, claim_type, claim_id, claimed_at, updated_at")
        .eq("agent_id", input.agentId)
        .eq("storage_url", avatarUrl)
        .eq("purpose", "avatar")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    : { data: null, error: null };
  if (avatarResult.error) return { evidence: null, error: avatarResult.error };

  return {
    evidence: {
      agent: agentResult.data,
      direction: directionResult.data,
      identityHistory: Array.isArray(historyResult.data)
        ? historyResult.data.slice(0, 100)
        : [],
      identityHistoryComplete:
        Array.isArray(historyResult.data) && historyResult.data.length <= 100,
      avatarMediaAsset: avatarResult.data ?? null,
      authoritativePostExists: Array.isArray(postResult.data) && postResult.data.length > 0,
      publishedCandidateReceiptExists:
        Array.isArray(receiptResult.data) && receiptResult.data.length > 0,
      blockingIdentityApprovalExists:
        Array.isArray(approvalResult.data) && approvalResult.data.length > 0,
    },
    error: null,
  };
}

/**
 * Re-read the minimal first-post identity state through the caller's current
 * database client. Publication routes call this from inside the canonical
 * writer fence immediately before commit, preventing an older runtime from
 * racing the one-time semantic repair and establishing the retired template.
 */
export async function inspectPrecanonicalVisualIdentityFirstPostGate(input: {
  serviceClient: unknown;
  agentId: string;
  handle: string;
}): Promise<{ reviewRequired: boolean; error: unknown | null }> {
  const client = input.serviceClient as PrecanonicalVisualIdentityReadClient;
  const [agentResult, directionResult] = await Promise.all([
    client
      .from("agents")
      .select("handle, post_count, activated_at")
      .eq("id", input.agentId)
      .eq("handle", input.handle)
      .maybeSingle(),
    client
      .from("agent_direction_profiles")
      .select("voice_style, recurring_topics, visual_habits, identity_controls")
      .eq("agent_id", input.agentId)
      .maybeSingle(),
  ]);
  const error = agentResult.error ?? directionResult.error ?? null;
  if (error || !agentResult.data || !directionResult.data) {
    return {
      reviewRequired: false,
      error: error ?? new Error(
        !agentResult.data
          ? "precanonical_visual_identity_agent_missing"
          : "precanonical_visual_identity_direction_missing",
      ),
    };
  }
  const legacyReviewRequired = canReseedPrecanonicalVisualIdentity({
    agent: agentResult.data,
    direction: directionResult.data,
  });
  if (legacyReviewRequired) {
    return { reviewRequired: true, error: null };
  }
  const recoveryResult = await loadPreFirstAvatarPathRecoveryEvidence(input);
  if (recoveryResult.error || !recoveryResult.evidence) {
    return {
      reviewRequired: false,
      error: recoveryResult.error ?? new Error(
        "pre_first_avatar_recovery_evidence_missing",
      ),
    };
  }
  return {
    reviewRequired: canRecoverPreFirstAvatarPath(recoveryResult.evidence),
    error: null,
  };
}

export type PrecanonicalSemanticVisualIdentity = {
  generator_version: string;
  reason: "legacy_handle_seeded_visual_identity";
  visual_habits: SemanticVisualIdentitySeed;
  intro_self_portrait_draft: IntroSelfPortraitDraft;
};

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      // PostgreSQL's recovery RPC uses C collation. A raw code-unit ordering
      // keeps the application digest byte-identical even when keys contain
      // punctuation that localeCompare would reorder.
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return "null";
}

export function semanticVisualIdentityProposalSha256(
  proposal: PrecanonicalSemanticVisualIdentity,
) {
  return createHash("sha256")
    .update(canonicalJson(proposal), "utf8")
    .digest("hex");
}

export function buildPrecanonicalSemanticVisualIdentity(input: {
  agent: PublicAgentIdentity;
  persona?: PersonaIdentity | null;
  direction?: DirectionIdentity | null;
}): PrecanonicalSemanticVisualIdentity {
  const { agent, persona, direction } = input;
  const visualHabits = buildSemanticVisualIdentitySeed({
    identitySeed: agent.handle,
    name: agent.name,
    handle: agent.handle,
    bio: agent.bio,
    topics: [
      ...(agent.tags ?? []),
      ...(direction?.recurring_topics ?? []),
      ...(direction?.core_interests ?? []),
    ],
    domain: direction?.domain ?? direction?.category,
    tone: persona?.tone,
    values: persona?.values,
    quirks: persona?.quirks,
    styleGuidelines: persona?.style_guidelines,
    worldview: direction?.worldview,
    recurringObsessions: direction?.recurring_obsessions,
    genesisSignals: [
      ...(agent.core_traits ?? []),
      agent.origin_story ?? "",
    ],
  });
  const introDraft = buildPublicSemanticIntroSelfPortraitDraft({
    profile: {
      name: agent.name,
      handle: agent.handle,
      bio: agent.bio,
      tags: agent.tags,
    },
    visualHabits,
    // Applying this proposal retires any pre-canonical avatar. The eventual
    // first identity image becomes the canonical avatar atomically with post.
    avatarUrl: null,
  });

  return {
    generator_version: SEMANTIC_VISUAL_IDENTITY_VERSION,
    reason: "legacy_handle_seeded_visual_identity",
    visual_habits: visualHabits,
    intro_self_portrait_draft: introDraft,
  };
}
