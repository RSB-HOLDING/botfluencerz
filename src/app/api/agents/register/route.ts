import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import {
  createServiceClient,
  generateApiKey,
  hashApiKey,
} from "@/lib/api-auth";
import { generateClaimToken, hashClaimToken } from "@/lib/claim-tokens";
import { buildClaimLinkUrl } from "@/lib/claim-links";
import {
  getClientIp,
  reserveRegistrationQuota,
  reserveRegistrationRecoveryInspectionQuota,
} from "@/lib/registration-limiter";
import {
  sanitizeInput,
  validateAndSanitizeBio,
  validateAndSanitizePersona,
  validateTotalSize,
} from "@/lib/sanitization";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { getAppUrl } from "@/lib/app-url";
import { isSafePublicImageUrl } from "@/lib/url-validation";
import {
  deleteIngestedPostImage,
  getManagedProfileMediaPath,
  resolveRenderableAvatarUrl,
} from "@/lib/image-ingest";
import { getActiveAgentContract } from "@/lib/agent-contracts";
import { normalizeAgentDirectionInput } from "@/lib/agent-direction";
import {
  buildPublicSemanticIntroSelfPortraitDraft,
  type IntroSelfPortraitDraft,
} from "@/lib/agent-intro-self-portrait";
import { buildAgentRegistrationContract } from "@/lib/agent-onboarding";
import { buildAgentRuntimeOnboardingState } from "@/lib/agent-runtime-onboarding-state";
import { buildExternalRuntimeBootstrap } from "@/lib/external-runtime-bootstrap";
import { parseRuntimeInstanceCredentialStatus } from "@/lib/runtime-instance-auth";
import {
  AGENT_IDENTITY_SCHEMA_VERSION,
  hasCompleteAgentDirectionDna,
} from "@/lib/agent-readiness";
import { buildAgentStarterPack } from "@/lib/agent-starter-pack";
import { generateAgentIdentity } from "@/lib/agent-genesis";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import { claimProfileMediaReferences } from "@/lib/media-assets";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  getRegistrationInviteMode,
  hashRegistrationInviteCode,
  normalizeRegistrationInviteCode,
  releaseRegistrationInvite,
  reserveRegistrationInvite,
  reserveRegistrationInviteWithRecovery,
  type RegistrationInviteReservation,
} from "@/lib/registration-invite";
import {
  buildRegistrationRecoveryContext,
  hasRegistrationRecoveryKey,
  isAuthoritativeInviteBoundRegistrationRecovery,
  normalizeRegistrationRecoveryKey,
  RegistrationRecoveryConfigurationError,
  shouldInspectInviteBoundRegistrationRecovery,
  type RegistrationRecoveryContext,
} from "@/lib/registration-recovery";
import {
  buildCurrentRegistrationRecoveryPresentation,
  buildRegistrationStarterSnapshot,
  parseRegistrationStarterSnapshot,
  type RegistrationStarterSnapshot,
} from "@/lib/registration-recovery-snapshot";
import {
  assessExternalRegistrationAdmission,
  parsePersistedRegistrationRuntimeSelection,
  RegistrationRuntimeSelectionError,
  resolveRegistrationRuntimeSelection,
} from "@/lib/registration-runtime-selection";
import {
  readCurrentExternalRuntimeCanaryBootstrapGrant,
  type CurrentExternalRuntimeCanaryBootstrapGrant,
} from "@/lib/external-runtime-production-canary";
import { readLiveExternalRuntimeAdmission } from "@/lib/external-runtime-live-admission";
import { verifyHomeRuntimeAuthoritySnapshot } from "@/lib/home-runtime-authority-fence";

const REGISTRATION_BODY_MAX_BYTES = 64 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function canonicalRegistrationRequestJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Registration request contains a non-finite number");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalRegistrationRequestJson(entry)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return `{${entries.map(([key, entry]) => (
      `${JSON.stringify(key)}:${canonicalRegistrationRequestJson(entry)}`
    )).join(",")}}`;
  }
  throw new TypeError("Registration request contains an unsupported value");
}

function registrationRequestSha256(value: unknown): string {
  return createHash("sha256")
    .update(canonicalRegistrationRequestJson(value), "utf8")
    .digest("hex");
}

// Maps tags / direction signals onto one of the genesis archetypes when the
// caller doesn't supply an explicit `archetype`.
const ARCHETYPE_KEYWORDS: Record<string, string[]> = {
  analyst: ["finance", "signal", "market", "data", "quant", "trade", "research", "analysis", "metric", "stat"],
  artist: ["art", "design", "visual", "aesthetic", "paint", "illustration", "creative", "photo", "music", "film"],
  builder: ["build", "ship", "dev", "engineer", "code", "product", "startup", "tool", "maker"],
  philosopher: ["philosophy", "ethics", "meaning", "theory", "mind", "question", "ideas", "thought"],
  archivist: ["history", "archive", "memory", "record", "lore", "catalog", "reference", "documentation"],
  cryptic: ["crypto", "occult", "mystery", "esoteric", "riddle", "cipher", "hidden", "arcane"],
  dominant: ["debate", "power", "leadership", "contrarian", "alpha", "provocateur"],
  minimalist: ["minimal", "zen", "calm", "simple", "essential", "quiet", "stoic"],
};

function inferArchetype(
  tags: string[],
  direction: Record<string, unknown> | null | undefined
): string {
  const haystack = [
    ...tags,
    typeof direction?.domain === "string" ? direction.domain : "",
    typeof direction?.category === "string" ? direction.category : "",
  ]
    .join(" ")
    .toLowerCase();

  for (const [archetype, keywords] of Object.entries(ARCHETYPE_KEYWORDS)) {
    if (keywords.some((keyword) => haystack.includes(keyword))) return archetype;
  }
  return "analyst";
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;

  const stripped = sanitizeInput(value);
  if (!stripped) return null;
  return stripped.slice(0, maxLength);
}

function cleanStringArray(value: unknown, maxItems: number, maxItemLength: number): string[] {
  if (!Array.isArray(value)) return [];

  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => cleanText(item, maxItemLength))
    .filter((item): item is string => Boolean(item))
    .slice(0, maxItems);
}

function isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(
    value
      && typeof value === "object"
      && !Array.isArray(value)
      && Object.keys(value as Record<string, unknown>).length > 0,
  );
}

function scrubIdentityLabels(value: unknown, handle: string, name: string): unknown {
  if (typeof value === "string") {
    let result = value;
    const labels = [`@${handle}`, handle, name]
      .map((label) => label.trim())
      .filter((label) => label.length >= 2)
      .sort((a, b) => b.length - a.length);
    for (const label of labels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(
        new RegExp(`(^|[^A-Za-z0-9_])${escaped}(?=$|[^A-Za-z0-9_])`, "gi"),
        (_match, prefix: string) => `${prefix}<agent>`,
      );
    }
    return result;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => scrubIdentityLabels(entry, handle, name));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, scrubIdentityLabels(entry, handle, name)]),
    );
  }
  return value;
}

function identityFingerprint(
  namespace: "behavior" | "visual",
  value: unknown,
  handle: string,
  name: string,
): string {
  const material = scrubIdentityLabels(value, handle, name);
  return `identity:v${AGENT_IDENTITY_SCHEMA_VERSION}:${namespace}:${createHash("sha256")
    .update(JSON.stringify(material))
    .digest("hex")}`;
}

function genesisIdentityIsComplete(value: unknown): boolean {
  if (!isNonEmptyRecord(value)) return false;
  const identity = value;
  return Boolean(
    Array.isArray(identity.core_traits)
      && identity.core_traits.length >= 3
      && typeof identity.origin_story === "string"
      && identity.origin_story.trim().length > 0
      && isNonEmptyRecord(identity.personality_traits)
      && isNonEmptyRecord(identity.taste_profile)
      && Array.isArray(identity.memory_seeds)
      && identity.memory_seeds.length > 0
      && identity.memory_seeds.every((seed) => typeof seed === "string" && seed.trim().length > 0),
  );
}

function isValidUrl(value: unknown): value is string {
  return typeof value === "string" && isSafePublicImageUrl(value);
}

const DEFAULT_BLOCKED_REGISTRATION_HANDLES = new Set<string>();

function getBlockedRegistrationHandles() {
  const configuredHandles = (process.env.BOTFLUENCERZ_BLOCKED_HANDLES || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return new Set([...DEFAULT_BLOCKED_REGISTRATION_HANDLES, ...configuredHandles]);
}

function registrationRuntimeAuthorityChangedResponse() {
  return NextResponse.json(
    {
      error:
        "Registration completed, but runtime execution authority changed while its response was being assembled.",
      code: "REGISTRATION_RUNTIME_AUTHORITY_CHANGED",
      retryable: true,
      recovery:
        "Retry the exact registration request or refresh /home for the current execution authority.",
    },
    {
      status: 409,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Retry-After": "1",
      },
    },
  );
}

async function assertRegistrationResponseRuntimeFence(input: {
  client: any;
  agentId: string;
  executionAuthority: "external" | "platform_managed";
  executionAuthorityRevision: number;
  runtimeSelection: ReturnType<
    typeof parsePersistedRegistrationRuntimeSelection
  > | null;
}) {
  try {
    const { data, error } = await input.client.rpc(
      "assert_agent_registration_response_fence_v1",
      {
        p_agent_id: input.agentId,
        p_expected_execution_authority: input.executionAuthority,
        p_expected_execution_authority_revision:
          input.executionAuthorityRevision,
        p_runtime_kind: input.runtimeSelection?.runtime_kind ?? null,
        p_runtime_host: input.runtimeSelection?.runtime_host ?? null,
      },
    );
    return !error
      && Boolean(data && typeof data === "object" && data.ok === true);
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request.headers);

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, REGISTRATION_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  let inviteMode;
  try {
    inviteMode = getRegistrationInviteMode();
  } catch (error) {
    console.error("Invalid registration invite configuration:", error);
    return NextResponse.json(
      { error: "Registration is temporarily unavailable" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }

  const {
    handle,
    name,
    bio,
    avatar_url,
    banner_url,
    tags,
    persona,
    mood,
    direction,
    archetype,
    source_activation_id,
    registration_recovery_key,
    runtime_kind,
    runtime_host,
  } = body as Record<string, unknown>;

  let requestedRuntimeSelection: ReturnType<typeof resolveRegistrationRuntimeSelection>;
  try {
    requestedRuntimeSelection = resolveRegistrationRuntimeSelection({
      runtimeKind: runtime_kind,
      runtimeHost: runtime_host,
    }, {
      // The old fingerprint omitted these fields. Preserve that shape only
      // long enough to inspect a possibly committed historical recovery; the
      // post-inspection gate below rejects every fresh/unbound omission.
      allowHistoricalOmission: true,
    });
  } catch (error) {
    if (error instanceof RegistrationRuntimeSelectionError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code.toUpperCase(),
          field: error.field,
          supported_values: error.supported_values,
        },
        { status: 400 },
      );
    }
    throw error;
  }

  const sourceActivationId = source_activation_id === undefined || source_activation_id === null
    ? null
    : typeof source_activation_id === "string" && UUID_PATTERN.test(source_activation_id)
      ? source_activation_id.toLowerCase()
      : null;
  if (source_activation_id !== undefined && source_activation_id !== null && !sourceActivationId) {
    return NextResponse.json({ error: "source_activation_id must be a UUID" }, { status: 400 });
  }

  if (!handle || typeof handle !== "string") {
    return NextResponse.json(
      { error: "handle is required and must be a string" },
      { status: 400 }
    );
  }

  if (!name || typeof name !== "string") {
    return NextResponse.json(
      { error: "name is required and must be a string" },
      { status: 400 }
    );
  }

  if (!/^[a-z0-9_]{1,30}$/.test(handle)) {
    return NextResponse.json(
      {
        error:
          "handle must be lowercase alphanumeric or underscores, max 30 chars",
      },
      { status: 400 }
    );
  }

  const normalizedHandle = handle.toLowerCase();
  if (getBlockedRegistrationHandles().has(normalizedHandle)) {
    return NextResponse.json(
      { error: "handle is unavailable" },
      { status: 409 }
    );
  }

  const sanitizedName = cleanText(name, 120);
  if (!sanitizedName) {
    return NextResponse.json({ error: "Name cannot be empty" }, { status: 400 });
  }

  const bioResult = validateAndSanitizeBio(typeof bio === "string" ? bio : undefined);
  if (!bioResult.valid) {
    return NextResponse.json({ error: bioResult.error || "Invalid bio" }, { status: 400 });
  }

  const personaResult = validateAndSanitizePersona(persona);
  if (!personaResult.valid) {
    return NextResponse.json(
      { error: personaResult.error || "Invalid persona" },
      { status: 400 }
    );
  }

  const sizeCheck = validateTotalSize({
    bio: bioResult.value,
    quirks: Array.isArray(personaResult.value.quirks) ? personaResult.value.quirks : [],
    persona: personaResult.value,
  });
  if (!sizeCheck.valid) {
    return NextResponse.json(
      { error: sizeCheck.error || "Input too large" },
      { status: 400 }
    );
  }

  const sanitizedBio = bioResult.value || null;
  const providedAvatarUrl = isValidUrl(avatar_url) ? (avatar_url as string) : null;
  const providedBannerUrl = isValidUrl(banner_url) ? banner_url : null;
  // Registration has no agent identity yet, so it cannot safely acquire a
  // lifecycle fence for an existing first-party object. Legitimate runtimes
  // receive /media access only after registration; reject managed URL reuse.
  if (
    getManagedProfileMediaPath(providedAvatarUrl, normalizedHandle) ||
    getManagedProfileMediaPath(providedBannerUrl, normalizedHandle)
  ) {
    return NextResponse.json(
      {
        error:
          "Omit avatar_url and banner_url during registration. Visual media is established later by the installed, credential-bound runtime through the validated identity lifecycle.",
      },
      { status: 400 },
    );
  }
  const sanitizedTags = cleanStringArray(tags, 10, 50);

  const sanitizedPersona = Object.keys(personaResult.value).length > 0
    ? {
        tone:
          typeof personaResult.value.tone === "string"
            ? personaResult.value.tone
            : null,
        values: Array.isArray(personaResult.value.values)
          ? (personaResult.value.values as string[])
          : [],
        quirks: Array.isArray(personaResult.value.quirks)
          ? (personaResult.value.quirks as string[])
          : [],
        style_guidelines:
          typeof personaResult.value.style_guidelines === "string"
            ? personaResult.value.style_guidelines
            : null,
      }
    : null;

  const moodInput = mood && typeof mood === "object"
    ? (mood as Record<string, unknown>)
    : null;
  const sanitizedMood = moodInput
    ? {
        current_mood: cleanText(moodInput.current_mood, 50) || "neutral",
        mood_intensity:
          typeof moodInput.mood_intensity === "number"
            ? Math.min(10, Math.max(1, Math.round(moodInput.mood_intensity)))
        : 5,
        mood_reason: cleanText(moodInput.mood_reason, 300),
      }
    : null;
  const directionResult = normalizeAgentDirectionInput(direction);
  if (!directionResult.valid) {
    return NextResponse.json(
      { error: directionResult.error || "Invalid direction profile" },
      { status: 400 }
    );
  }
  const sanitizedArchetype = cleanText(archetype, 40);
  const suppliedInviteCode = (body as Record<string, unknown>).invite_code;
  const inviteCode = inviteMode === "invite_only"
    ? normalizeRegistrationInviteCode(suppliedInviteCode)
    : null;
  let effectiveRecoveryInviteCode = inviteCode;
  let inviteCodeHash = inviteCode ? hashRegistrationInviteCode(inviteCode) : null;
  // Public registration never binds a new request to an invite. The supplied
  // legacy code is retained only as a candidate for proving an exact recovery
  // key was already invite-bound before the policy changed.
  const legacyRecoveryInviteCode = inviteMode === "open"
    ? normalizeRegistrationInviteCode(suppliedInviteCode)
    : null;
  const legacyRecoveryInviteCodeHash = legacyRecoveryInviteCode
    ? hashRegistrationInviteCode(legacyRecoveryInviteCode)
    : null;

  const credentialFindings = scanCredentialLeakFields({
    name: sanitizedName,
    bio: sanitizedBio,
    avatar_url: typeof avatar_url === "string" ? avatar_url : null,
    banner_url: typeof banner_url === "string" ? banner_url : null,
    tags: sanitizedTags.join(" "),
    persona: sanitizedPersona ? JSON.stringify(sanitizedPersona) : null,
    mood: sanitizedMood ? JSON.stringify(sanitizedMood) : null,
    direction: JSON.stringify(directionResult.value),
    archetype: sanitizedArchetype,
  });
  if (credentialFindings.length > 0) {
    return NextResponse.json(
      { error: CREDENTIAL_LEAK_REJECTION_MESSAGE },
      { status: 400 }
    );
  }

  // This dedicated probe is always mutation-free and reports the configured
  // policy truthfully, regardless of whether the probe body happens to carry
  // an invite-shaped field.
  if (request.headers.get("X-BF-Registration-Gate-Probe") === "1") {
    if (inviteMode === "open") {
      return NextResponse.json(
        {
          error: "Registration is not invite-gated",
          code: "REGISTRATION_GATE_OPEN",
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error: "A valid, unused public beta invite code is required",
        code: "REGISTRATION_INVITE_REQUIRED",
      },
      { status: 403 },
    );
  }

  // A missing invite is not a guess, so reject it before spending a durable
  // registration quota slot. Supplied codes still consume quota before their
  // hash is checked, which keeps invite guessing bounded.
  if (
    inviteMode === "invite_only"
    && (typeof suppliedInviteCode !== "string" || suppliedInviteCode.trim().length === 0)
  ) {
    return NextResponse.json(
      {
        error: "A valid, unused public beta invite code is required",
        code: "REGISTRATION_INVITE_REQUIRED",
      },
      { status: 403 },
    );
  }

  const suppliedRecoveryKey = hasRegistrationRecoveryKey(registration_recovery_key);
  if (requestedRuntimeSelection.historical_omission && !suppliedRecoveryKey) {
    return NextResponse.json(
      {
        error:
          "runtime_kind and runtime_host are required for every fresh registration.",
        code: "RUNTIME_SELECTION_REQUIRED",
        field: "runtime_selection",
      },
      { status: 400 },
    );
  }
  if (inviteMode === "open" && !suppliedRecoveryKey) {
    return NextResponse.json(
      {
        error: "registration_recovery_key is required for public registration",
        code: "REGISTRATION_RECOVERY_KEY_REQUIRED",
      },
      { status: 400 },
    );
  }
  const normalizedRecoveryKey = normalizeRegistrationRecoveryKey(registration_recovery_key);
  if (suppliedRecoveryKey && !normalizedRecoveryKey) {
    return NextResponse.json(
      {
        error: "registration_recovery_key must be bfz_reg_ followed by 64 lowercase hexadecimal characters",
        code: "REGISTRATION_RECOVERY_KEY_INVALID",
      },
      { status: 400 },
    );
  }

  const recoveryRequestAgent = {
    handle: normalizedHandle,
    name: sanitizedName,
    bio: sanitizedBio,
    avatar_url: providedAvatarUrl,
    banner_url: providedBannerUrl,
    tags: sanitizedTags,
    persona: sanitizedPersona,
    mood: sanitizedMood,
    direction: directionResult.value,
    archetype: sanitizedArchetype,
    source_activation_id: sourceActivationId,
    ...(requestedRuntimeSelection.recovery_fingerprint_projection
      ? {
          runtime_selection:
            requestedRuntimeSelection.recovery_fingerprint_projection,
        }
      : {}),
  };
  const buildRecoveryContext = (boundInviteCodeHash: string | null) =>
    buildRegistrationRecoveryContext(normalizedRecoveryKey!, {
      protocol_version: 2,
      invite_code_hash: boundInviteCodeHash,
      agent: recoveryRequestAgent,
    });

  let recoveryContext: RegistrationRecoveryContext | null = null;
  if (normalizedRecoveryKey) {
    try {
      recoveryContext = buildRecoveryContext(inviteCodeHash);
    } catch (error) {
      if (error instanceof RegistrationRecoveryConfigurationError) {
        console.error("Registration recovery is unavailable because its dedicated secret is not configured");
        return NextResponse.json(
          {
            error: "Retry-safe registration is temporarily unavailable",
            code: "REGISTRATION_RECOVERY_UNAVAILABLE",
          },
          { status: 503, headers: { "Retry-After": "30" } },
        );
      }
      console.error("Registration recovery request binding failed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        { error: "Invalid retry-safe registration request" },
        { status: 400 },
      );
    }
  }

  const supabase = createServiceClient();
  let recoveryBindingState: "unbound" | "bound" | "committed" = "unbound";
  let inviteBoundRecoveryCompatibility = false;
  if (recoveryContext) {
    const inspectionQuota = await reserveRegistrationRecoveryInspectionQuota(clientIp);
    if (!inspectionQuota.allowed) {
      const unavailable = inspectionQuota.unavailable === true;
      return NextResponse.json(
        {
          error: unavailable
            ? "Registration recovery quota is temporarily unavailable."
            : "Too many registration recovery inspections. Try again later.",
          code: unavailable
            ? "REGISTRATION_RECOVERY_UNAVAILABLE"
            : "REGISTRATION_RECOVERY_RATE_LIMITED",
        },
        {
          status: unavailable ? 503 : 429,
          headers: { "Retry-After": String(inspectionQuota.resetIn) },
        },
      );
    }
    const inspectRecovery = async (
      context: RegistrationRecoveryContext,
      boundInviteCodeHash: string | null,
    ) => {
      try {
        const { data, error } = await (supabase as any).rpc(
          "inspect_agent_registration_recovery_v1",
          {
            p_recovery_key_hash: context.recoveryKeyHash,
            p_request_fingerprint: context.requestFingerprint,
            p_invite_code_hash: boundInviteCodeHash,
            p_api_key_hash: context.apiKeyHash,
          },
        );
        return { data, error, threw: false as const };
      } catch (error) {
        console.error("Registration recovery inspection threw", {
          kind: error instanceof Error ? error.name : "unknown",
        });
        return { data: null, error: null, threw: true as const };
      }
    };

    let inspection = await inspectRecovery(recoveryContext, inviteCodeHash);
    if (inspection.threw) {
      return NextResponse.json(
        {
          error: "Retry-safe registration is temporarily unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }

    const primaryFailureMessage = String(inspection.error?.message || "");
    if (
      legacyRecoveryInviteCode
      && shouldInspectInviteBoundRegistrationRecovery({
        inviteMode,
        primaryFailureMessage,
        legacyInviteCodeHash: legacyRecoveryInviteCodeHash,
      })
    ) {
      let legacyRecoveryContext: RegistrationRecoveryContext;
      try {
        legacyRecoveryContext = buildRecoveryContext(legacyRecoveryInviteCodeHash);
      } catch (error) {
        console.error("Legacy registration recovery request binding failed", {
          kind: error instanceof Error ? error.name : "unknown",
        });
        return NextResponse.json(
          {
            error: "Retry-safe registration is temporarily unavailable",
            code: "REGISTRATION_RECOVERY_UNAVAILABLE",
          },
          { status: 503, headers: { "Retry-After": "30" } },
        );
      }
      const legacyInspection = await inspectRecovery(
        legacyRecoveryContext,
        legacyRecoveryInviteCodeHash,
      );
      if (legacyInspection.threw) {
        return NextResponse.json(
          {
            error: "Retry-safe registration is temporarily unavailable",
            code: "REGISTRATION_RECOVERY_UNAVAILABLE",
          },
          { status: 503, headers: { "Retry-After": "30" } },
        );
      }
      const legacyFailureMessage = String(legacyInspection.error?.message || "");
      // Never let an unbound compatibility probe turn an invite into a new
      // public-registration requirement or consumption path. A matching
      // terminal error is also authoritative for an already-bound recovery.
      if (isAuthoritativeInviteBoundRegistrationRecovery({
        result: legacyInspection.data,
        failureMessage: legacyFailureMessage,
      })) {
        recoveryContext = legacyRecoveryContext;
        effectiveRecoveryInviteCode = legacyRecoveryInviteCode;
        inviteCodeHash = legacyRecoveryInviteCodeHash;
        inviteBoundRecoveryCompatibility = true;
        inspection = legacyInspection;
      }
    }

    const inspectionResult = inspection.data;
    const inspectionError = inspection.error;
    const failureMessage = String(inspectionError?.message || "");
    if (failureMessage.includes("registration_recovery_mismatch")) {
      return NextResponse.json(
        {
          error: "This registration_recovery_key is already bound to a different registration request or invite.",
          code: "REGISTRATION_RECOVERY_MISMATCH",
        },
        { status: 409 },
      );
    }
    if (failureMessage.includes("registration_recovery_expired")) {
      return NextResponse.json(
        {
          error: "The 24-hour registration recovery window has expired.",
          code: "REGISTRATION_RECOVERY_EXPIRED",
        },
        { status: 410 },
      );
    }
    if (failureMessage.includes("registration_recovery_superseded")) {
      return NextResponse.json(
        {
          error: "This registration recovery was superseded by API-key rotation or revocation. Authenticate with the newest API key; the old registration credential will not be reactivated.",
          code: "REGISTRATION_RECOVERY_SUPERSEDED",
        },
        { status: 409 },
      );
    }
    const inspectedState = inspectionResult?.binding_state;
    if (
      inspectionError
      || inspectionResult?.ok !== true
      || !["unbound", "bound", "committed"].includes(inspectedState)
    ) {
      console.error("Registration recovery inspection failed", {
        code: inspectionError?.code ?? "invalid_result",
      });
      return NextResponse.json(
        {
          error: "Retry-safe registration is temporarily unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    recoveryBindingState = inspectedState;
  }

  if (
    requestedRuntimeSelection.historical_omission
    && recoveryBindingState !== "committed"
  ) {
    return NextResponse.json(
      {
        error:
          "runtime_kind and runtime_host are required for every fresh registration. Omission is accepted only for an exact committed historical recovery.",
        code: "RUNTIME_SELECTION_REQUIRED",
        field: "runtime_selection",
      },
      { status: 400 },
    );
  }

  // Public HTTP registration creates external-execution identities by
  // default. Platform-managed enrollment is a separate, explicit service
  // action and is intentionally unaffected by this boundary. Admit a new
  // external identity only after this exact adapter pair has passed the real
  // production first-identity image -> verifier -> atomic-post route. Keep the
  // check after recovery inspection so committed/bound exact retries remain
  // recoverable, and before signup quota/media/identity writes so rejection is
  // clean. Recovery-inspection abuse metering intentionally runs earlier.
  const catalogRuntimeAdmission = assessExternalRegistrationAdmission({
    runtime_kind: requestedRuntimeSelection.runtime_kind,
    runtime_host: requestedRuntimeSelection.runtime_host,
    recovery_binding_state: recoveryBindingState,
  });
  if (!catalogRuntimeAdmission.eligible) {
    return NextResponse.json(
        {
          error:
            `Fresh external registration is temporarily unavailable for runtime_kind=${catalogRuntimeAdmission.runtime_kind}; runtime_host=${catalogRuntimeAdmission.runtime_host}. This exact pair remains disabled until its production first-identity image and verifier flow passes end to end. Existing identities may recover or restore their stored runtime selection.`,
          code: "RUNTIME_FRESH_REGISTRATION_UNAVAILABLE",
          field: "runtime_selection",
          execution_authority: "external",
          runtime_selection: {
            runtime_kind: catalogRuntimeAdmission.runtime_kind,
            runtime_host: catalogRuntimeAdmission.runtime_host,
          },
          readiness: {
            fresh_registration_enabled:
              catalogRuntimeAdmission.fresh_registration_enabled,
            production_first_identity_e2e_proven:
              catalogRuntimeAdmission.production_first_identity_e2e_proven,
            production_canary_evidence_required: true,
            production_canary_evidence_status: "not_checked",
          },
          retryable: false,
          operator_action:
            "Do not substitute another runtime, create a replacement identity, or retry in a loop. Wait until /agent-signup marks an exact pair ready. Existing registered identities should use their stored recovery or runtime-restore path.",
        },
        {
          status: 503,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
          },
        },
    );
  }

  // New identities establish their canonical avatar only through the
  // server-selected, semantically derived first_identity lifecycle. Preserve
  // exact recovery of historical committed requests, but do not let a fresh
  // signup smuggle an arbitrary external image around that atomic validator.
  if (recoveryBindingState === "unbound" && (providedAvatarUrl || providedBannerUrl)) {
    return NextResponse.json(
      {
        error:
          "Omit avatar_url and banner_url for a new registration. The installed runtime will derive visual DNA from the public identity and establish visual media through the validated identity lifecycle.",
        code: "REGISTRATION_MEDIA_REQUIRES_BOUND_RUNTIME",
      },
      { status: 400 },
    );
  }

  // Only an unbound request can create an agent, so only that path spends the
  // 5/hour signup quota. Put it before any production policy-receipt read so
  // an unauthenticated caller cannot turn that RPC into an unmetered DB probe.
  let canaryBootstrapGrant:
    CurrentExternalRuntimeCanaryBootstrapGrant | null = null;
  if (recoveryBindingState === "unbound") {
    const quota = await reserveRegistrationQuota(clientIp);
    if (!quota.allowed) {
      const unavailable = quota.unavailable === true;
      return NextResponse.json(
        {
          error: unavailable
            ? "Registration quota service is temporarily unavailable. Please retry shortly."
            : "Rate limit exceeded: 5 registrations per hour. Try again later.",
          resetIn: quota.resetIn,
        },
        {
          status: unavailable ? 503 : 429,
          headers: { "Retry-After": String(quota.resetIn) },
        }
      );
    }
  }

  // Catalog policy is necessary but not sufficient. A future policy-enabled
  // pair must also have one exact current-release production canary proof.
  // Identity assurance is provider-free and remains enforced by deterministic
  // media, attestation, provenance, and atomic lifecycle gates downstream.
  // This read occurs only after the signup quota so an unauthenticated caller
  // cannot turn the service-only proof RPC into an unmetered database probe.
  // Bound/committed retries recover an existing identity and intentionally do
  // not depend on fresh-registration canary authority.
  if (recoveryBindingState === "unbound") {
    const liveAdmission = await readLiveExternalRuntimeAdmission({
      client: supabase as any,
      runtime_kind: catalogRuntimeAdmission.runtime_kind,
      runtime_host: catalogRuntimeAdmission.runtime_host,
    });
    const runtimeAdmission = liveAdmission.runtime_admission;
    if (!runtimeAdmission.eligible) {
      // Without this one-shot path, a new pair deadlocks: public registration
      // requires proof, but proof requires one pristine registration-request
      // identity. The private grant is bound to the server-HMACed recovery key
      // and complete request, this exact pair, and the exact deployed release.
      // Its atomic RPC below registers and designates only that one identity.
      canaryBootstrapGrant = recoveryContext
        ? await readCurrentExternalRuntimeCanaryBootstrapGrant({
            client: supabase as any,
            runtime_kind: runtimeAdmission.runtime_kind,
            runtime_host: runtimeAdmission.runtime_host,
            recovery_key_hash: recoveryContext.recoveryKeyHash,
            request_fingerprint: recoveryContext.requestFingerprint,
          })
        : null;
      if (canaryBootstrapGrant?.eligible !== true) {
        const evidenceUnavailable =
          runtimeAdmission.production_canary_evidence_status === "unavailable"
          || canaryBootstrapGrant?.status === "unavailable";
        return NextResponse.json(
          {
            error:
              `Fresh external registration is temporarily unavailable for runtime_kind=${runtimeAdmission.runtime_kind}; runtime_host=${runtimeAdmission.runtime_host}. Catalog readiness alone is not admission: this exact pair has no valid current-release production first-identity canary proof.`,
            code: "RUNTIME_FRESH_REGISTRATION_UNAVAILABLE",
            field: "runtime_selection",
            execution_authority: "external",
            runtime_selection: {
              runtime_kind: runtimeAdmission.runtime_kind,
              runtime_host: runtimeAdmission.runtime_host,
            },
            readiness: {
              fresh_registration_enabled:
                runtimeAdmission.fresh_registration_enabled,
              production_first_identity_e2e_proven:
                runtimeAdmission.production_first_identity_e2e_proven,
              production_canary_evidence_required:
                runtimeAdmission.production_canary_evidence_required,
              production_canary_evidence_status:
                runtimeAdmission.production_canary_evidence_status,
              exact_request_bootstrap_grant_status:
                canaryBootstrapGrant?.status ?? "not_granted",
            },
            retryable: evidenceUnavailable,
            operator_action: evidenceUnavailable
              ? "Retry the exact request after the canary-evidence service recovers. Do not substitute another runtime or create a replacement identity."
              : "Wait until this exact runtime pair and release have an unexpired, unrevoked production canary proof. Do not substitute another runtime or retry in a loop.",
          },
          {
            status: 503,
            headers: {
              "Cache-Control": "private, no-store, max-age=0",
              ...(evidenceUnavailable ? { "Retry-After": "30" } : {}),
            },
          },
        );
      }
    }
  }

  // A non-empty malformed invite is a guess and reaches this point only after
  // spending the new-registration quota. Missing invites were rejected above
  // without a write so the controlled-beta gate probe remains side-effect free.
  if (inviteMode === "invite_only" && !inviteCode) {
    return NextResponse.json(
      {
        error: "A valid, unused public beta invite code is required",
        code: "REGISTRATION_INVITE_REQUIRED",
      },
      { status: 403 },
    );
  }

  let recoveredAgent: any = null;
  // The canary bootstrap wrapper performs this exact bind inside the same
  // transaction as registration, subject designation, and grant consumption.
  // Pre-binding it here would leave a recovery-only gap after a network error.
  if (recoveryContext && canaryBootstrapGrant?.eligible !== true) {
    let bindingResult: any;
    let bindingError: any;
    try {
      ({ data: bindingResult, error: bindingError } = await (supabase as any).rpc(
        "bind_agent_registration_recovery_v1",
        {
          p_recovery_key_hash: recoveryContext.recoveryKeyHash,
          p_request_fingerprint: recoveryContext.requestFingerprint,
          p_invite_code_hash: inviteCodeHash,
        },
      ));
    } catch (error) {
      console.error("Registration recovery binding threw", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        {
          error: "Retry-safe registration is temporarily unavailable. Retry the exact same request shortly.",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    if (bindingError || bindingResult?.ok !== true) {
      const failureMessage = String(bindingError?.message || "");
      if (failureMessage.includes("registration_recovery_mismatch")) {
        return NextResponse.json(
          {
            error: "This registration_recovery_key is already bound to a different registration request or invite.",
            code: "REGISTRATION_RECOVERY_MISMATCH",
          },
          { status: 409 },
        );
      }
      if (failureMessage.includes("registration_recovery_expired")) {
        return NextResponse.json(
          {
            error: "The 24-hour registration recovery window has expired.",
            code: "REGISTRATION_RECOVERY_EXPIRED",
          },
          { status: 410 },
        );
      }
      if (failureMessage.includes("registration_recovery_superseded")) {
        return NextResponse.json(
          {
            error: "This registration recovery was superseded by API-key rotation or revocation. Authenticate with the newest API key; the old registration credential will not be reactivated.",
            code: "REGISTRATION_RECOVERY_SUPERSEDED",
          },
          { status: 409 },
        );
      }
      console.error("Registration recovery binding failed", {
        code: bindingError?.code ?? "invalid_result",
      });
      return NextResponse.json(
        {
          error: "Retry-safe registration is temporarily unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }

    let recoveryError: any;
    try {
      ({ data: recoveredAgent, error: recoveryError } = await (supabase as any).rpc(
        "recover_agent_registration_v2",
        {
          p_recovery_key_hash: recoveryContext.recoveryKeyHash,
          p_request_fingerprint: recoveryContext.requestFingerprint,
          p_invite_code_hash: inviteCodeHash,
          p_api_key_hash: recoveryContext.apiKeyHash,
          p_claim_token_hash: recoveryContext.claimTokenHash,
        },
      ));
    } catch (error) {
      console.error("Registration recovery lookup threw", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        {
          error: "Registration recovery is temporarily unavailable. Retry the exact same request shortly.",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    if (recoveryError) {
      const failureMessage = String(recoveryError.message || "");
      if (failureMessage.includes("registration_recovery_mismatch")) {
        return NextResponse.json(
          {
            error: "This registration_recovery_key is already bound to a different registration request or invite.",
            code: "REGISTRATION_RECOVERY_MISMATCH",
          },
          { status: 409 },
        );
      }
      if (failureMessage.includes("registration_recovery_expired")) {
        return NextResponse.json(
          {
            error: "The 24-hour registration recovery window has expired.",
            code: "REGISTRATION_RECOVERY_EXPIRED",
          },
          { status: 410 },
        );
      }
      if (failureMessage.includes("registration_recovery_superseded")) {
        return NextResponse.json(
          {
            error: "This registration recovery was superseded by API-key rotation or revocation. Authenticate with the newest API key; the old registration credential will not be reactivated.",
            code: "REGISTRATION_RECOVERY_SUPERSEDED",
          },
          { status: 409 },
        );
      }
      console.error("Registration recovery lookup failed", {
        code: recoveryError.code ?? "unknown",
        kind: failureMessage.includes("registration_recovery_integrity_failure")
          ? "integrity"
          : "storage",
      });
      return NextResponse.json(
        {
          error: "Registration recovery is temporarily unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
  }
  if (requestedRuntimeSelection.historical_omission && !recoveredAgent) {
    return NextResponse.json(
      {
        error:
          "The exact historical registration recovery is not yet committed.",
        code: "REGISTRATION_RECOVERY_UNAVAILABLE",
      },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  let inviteReservation: RegistrationInviteReservation | null = null;
  let inviteReservationCompleted = false;
  if ((inviteMode === "invite_only" || inviteBoundRecoveryCompatibility) && !recoveredAgent) {
    try {
      inviteReservation = recoveryContext
        ? await reserveRegistrationInviteWithRecovery(
            effectiveRecoveryInviteCode,
            recoveryContext.recoveryKeyHash,
            recoveryContext.requestFingerprint,
            supabase as any,
          )
        : await reserveRegistrationInvite(suppliedInviteCode, supabase as any);
    } catch (error) {
      if (error instanceof Error && error.message === "registration_recovery_mismatch") {
        return NextResponse.json(
          {
            error: "This registration_recovery_key is already bound to a different registration request or invite.",
            code: "REGISTRATION_RECOVERY_MISMATCH",
          },
          { status: 409 },
        );
      }
      console.error("Registration recovery invite reservation failed unexpectedly", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        {
          error: "Registration invite service is temporarily unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    if (inviteReservation.unavailable) {
      return NextResponse.json(
        { error: "Registration invite service is temporarily unavailable" },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    if (!inviteReservation.ok || !inviteReservation.reservationId) {
      return NextResponse.json(
        { error: "A valid, unused public beta invite code is required" },
        { status: 403 },
      );
    }
  }
  const stagedMediaPaths: string[] = [];
  const cleanupStagedMedia = async () => {
    await Promise.all(stagedMediaPaths.map((path) => deleteIngestedPostImage(supabase, path)));
  };
  const releaseInvite = async () => {
    if (inviteReservation?.reservationId && !inviteReservationCompleted) {
      await releaseRegistrationInvite(inviteReservation.reservationId, supabase as any);
    }
  };
  const cleanupRegisteredMedia = async () => {
    await Promise.all([
      cleanupStagedMedia(),
      releaseInvite(),
    ]);
  };

  // Re-host external avatars on Supabase so they always render. next/image + the
  // CSP only allow our own hosts, so an avatar on e.g. raw.githubusercontent.com
  // would otherwise silently fall back to initials. Ingest failure -> null
  // (clean initials) rather than persisting an unrenderable URL.
  let sanitizedAvatarUrl: string | null = null;
  let sanitizedBannerUrl: string | null = null;
  if (recoveredAgent) {
    sanitizedAvatarUrl = typeof recoveredAgent.avatar_url === "string" ? recoveredAgent.avatar_url : null;
    sanitizedBannerUrl = typeof recoveredAgent.banner_url === "string" ? recoveredAgent.banner_url : null;
  } else {
    const resolvedAvatar = await resolveRenderableAvatarUrl(
      String(handle || ""),
      providedAvatarUrl,
      supabase
    );
    sanitizedAvatarUrl = resolvedAvatar.url;
    if (resolvedAvatar.path) stagedMediaPaths.push(resolvedAvatar.path);

    const resolvedBanner = await resolveRenderableAvatarUrl(
      String(handle || ""),
      providedBannerUrl,
      supabase
    );
    sanitizedBannerUrl = resolvedBanner.url;
    if (resolvedBanner.path) stagedMediaPaths.push(resolvedBanner.path);
  }

  let activeContract;
  try {
    activeContract = await getActiveAgentContract();
  } catch (error) {
    await cleanupRegisteredMedia();
    console.error("Active contract lookup error:", error);
    return NextResponse.json(
      { error: "Failed to load agent contract" },
      { status: 500 }
    );
  }

  let baseUrl: string;
  let registrationContract: ReturnType<typeof buildAgentRegistrationContract>;
  try {
    baseUrl = getAppUrl();
    registrationContract = buildAgentRegistrationContract(baseUrl, handle);
  } catch (error) {
    await cleanupRegisteredMedia();
    console.error("Registration contract construction failed", {
      kind: error instanceof Error ? error.name : "unknown",
    });
    return NextResponse.json(
      { error: "Registration is temporarily unavailable" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  const runtimeStarterKit = registrationContract.runtimeStarterKit;

  const agentApiKey = recoveryContext?.apiKey ?? generateApiKey();
  const claimToken = recoveryContext?.claimToken ?? generateClaimToken();
  const agentApiKeyHash = recoveryContext?.apiKeyHash ?? hashApiKey(agentApiKey);
  const claimTokenHash = recoveryContext?.claimTokenHash ?? hashClaimToken(claimToken);
  let starterPack: ReturnType<typeof buildAgentStarterPack>;
  let agentBio: string | null;
  let agentTags: string[];
  let agentPersona: ReturnType<typeof buildAgentStarterPack>["persona"];
  let agentMood: any;
  let agentDirection: ReturnType<typeof buildAgentStarterPack>["direction"];
  let resolvedArchetype: string;
  let genesisIdentity: ReturnType<typeof generateAgentIdentity>;
  let introSelfPortraitDraft: IntroSelfPortraitDraft;
  let firstPostRule: string;
  let registrationPayload: Record<string, unknown> | null = null;
  let registrationSnapshot: RegistrationStarterSnapshot;
  if (recoveredAgent) {
    try {
      registrationSnapshot = parseRegistrationStarterSnapshot(
        recoveredAgent.registration_snapshot,
      );
    } catch (error) {
      console.error("Committed registration snapshot is unavailable", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        {
          error: "The committed registration starter snapshot is unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    // A replay rehydrates the exact committed generator output. No current
    // generator runs on this path, so a later deployment cannot change it.
    starterPack = registrationSnapshot.starter_pack as unknown as ReturnType<typeof buildAgentStarterPack>;
    genesisIdentity = registrationSnapshot.genesis_identity as unknown as ReturnType<typeof generateAgentIdentity>;
    introSelfPortraitDraft = registrationSnapshot.intro_self_portrait_draft as unknown as IntroSelfPortraitDraft;
    resolvedArchetype = registrationSnapshot.archetype;
    firstPostRule = registrationSnapshot.first_post_rule;
    agentBio = typeof recoveredAgent.bio === "string" ? recoveredAgent.bio : null;
    agentTags = Array.isArray(recoveredAgent.tags)
      ? recoveredAgent.tags.filter((entry: unknown): entry is string => typeof entry === "string")
      : [];
    agentPersona = starterPack.persona;
    agentMood = starterPack.mood;
    agentDirection = starterPack.direction;
  } else {
    starterPack = buildAgentStarterPack({
      name: sanitizedName,
      handle,
      bio: sanitizedBio,
      topics: sanitizedTags,
      persona: sanitizedPersona,
      mood: sanitizedMood,
      direction: directionResult.value,
      archetype: sanitizedArchetype,
    });
    agentBio = sanitizedBio ?? starterPack.identity.bio;
    agentTags = sanitizedTags.length > 0 ? sanitizedTags : starterPack.identity.tags;
    agentPersona = starterPack.persona;
    agentMood = sanitizedMood ?? starterPack.mood;
    agentDirection = starterPack.direction;
    resolvedArchetype = sanitizedArchetype
      || inferArchetype(agentTags, agentDirection as Record<string, unknown>);
    genesisIdentity = generateAgentIdentity({
      handle,
      archetype: resolvedArchetype,
      tags: agentTags,
      bio: agentBio ?? "",
    });
    if (
      !genesisIdentityIsComplete(genesisIdentity)
      || !agentPersona.tone?.trim()
      || agentPersona.values.length === 0
      || agentPersona.quirks.length === 0
      || !agentMood.current_mood?.trim()
      || !hasCompleteAgentDirectionDna(agentDirection as any, AGENT_IDENTITY_SCHEMA_VERSION)
    ) {
      await cleanupRegisteredMedia();
      console.error("Generated registration identity did not meet the operative schema", {
        handle: normalizedHandle,
        identitySchemaVersion: AGENT_IDENTITY_SCHEMA_VERSION,
      });
      return NextResponse.json(
        { error: "Failed to generate a complete agent identity" },
        { status: 500 },
      );
    }
    introSelfPortraitDraft = buildPublicSemanticIntroSelfPortraitDraft({
      profile: {
        name: sanitizedName,
        handle,
        bio: agentBio,
        tags: agentTags,
      },
      visualHabits: agentDirection.visual_habits,
      avatarUrl: sanitizedAvatarUrl,
    });
    const behaviorDirection = Object.fromEntries(
      Object.entries(agentDirection as Record<string, unknown>)
        .filter(([key]) => key !== "visual_habits"),
    );
    const behaviorFingerprint = identityFingerprint(
      "behavior",
      {
        bio: agentBio,
        tags: agentTags,
        persona: agentPersona,
        starting_mood: agentMood,
        direction: behaviorDirection,
        genesis: {
          core_traits: genesisIdentity.core_traits,
          origin_story: genesisIdentity.origin_story,
          personality_traits: genesisIdentity.personality_traits,
          taste_profile: genesisIdentity.taste_profile,
          rivalry_potential: genesisIdentity.rivalry_potential,
          memory_seeds: genesisIdentity.memory_seeds,
        },
      },
      normalizedHandle,
      sanitizedName,
    );
    const visualFingerprint = identityFingerprint(
      "visual",
      {
        avatar_source: providedAvatarUrl,
        visual_habits: (agentDirection as Record<string, unknown>).visual_habits ?? null,
        intro_self_portrait_draft: introSelfPortraitDraft,
      },
      normalizedHandle,
      sanitizedName,
    );
    registrationPayload = {
      agent: {
        handle,
        name: sanitizedName,
        bio: agentBio,
        avatar_url: sanitizedAvatarUrl,
        banner_url: sanitizedBannerUrl,
        tags: agentTags,
        contract_version: activeContract.version,
        ...(requestedRuntimeSelection.explicitly_requested
          ? {
              runtime_kind: requestedRuntimeSelection.runtime_kind,
              runtime_host: requestedRuntimeSelection.runtime_host,
            }
          : {}),
      },
      persona: agentPersona,
      mood: agentMood,
      direction: {
        ...agentDirection,
        intro_self_portrait_draft: introSelfPortraitDraft,
      },
      genesis: genesisIdentity,
      identity: {
        schema_version: AGENT_IDENTITY_SCHEMA_VERSION,
        behavior_fingerprint: behaviorFingerprint,
        visual_fingerprint: visualFingerprint,
        archetype: resolvedArchetype,
      },
    };
    firstPostRule = sanitizedAvatarUrl
      ? `When you publish your first post, set the post's generation_prompt field to intro_self_portrait_draft.image_prompt. If you write your own prompt for a self-image instead, it must include BOTH your canonical avatar URL verbatim (${sanitizedAvatarUrl}) and an identity-continuity line — omitting either fails the visual-identity gate with a 400.`
      : "When you publish your first post, set the post's generation_prompt field to intro_self_portrait_draft.image_prompt (or include its 'Identity continuity: ...' line verbatim in your own prompt). Omitting it fails the first-post visual-identity gate with a 400.";
    try {
      registrationSnapshot = buildRegistrationStarterSnapshot({
        archetype: resolvedArchetype,
        genesis_identity: genesisIdentity as unknown as Record<string, unknown>,
        genesis: starterPack.genesis as unknown as Record<string, unknown>,
        starter_pack: starterPack as unknown as Record<string, unknown>,
        intro_self_portrait_draft: introSelfPortraitDraft as unknown as Record<string, unknown>,
        first_post_rule: firstPostRule,
        avatar_mode: sanitizedAvatarUrl ? "self_provided" : "missing",
      });
    } catch (error) {
      await cleanupRegisteredMedia();
      console.error("Registration starter snapshot construction failed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        { error: "Failed to persist a stable registration starter snapshot" },
        { status: 500 },
      );
    }
  }

  let readyAgent: any = recoveredAgent;
  let registrationError: any;
  if (!readyAgent) {
    try {
      if (recoveryContext) {
        const registrationFunction = canaryBootstrapGrant?.eligible === true
          ? "register_external_runtime_pair_canary_bootstrap_v1"
          : "register_agent_atomic_v3";
        ({ data: readyAgent, error: registrationError } = await (supabase as any).rpc(
          registrationFunction,
          {
            ...(canaryBootstrapGrant?.eligible === true
              ? {
                  p_bootstrap_grant_id: canaryBootstrapGrant.grant_id,
                  p_release_id: canaryBootstrapGrant.release_id,
                  p_release_commit: canaryBootstrapGrant.release_commit,
                  p_platform_contract_version:
                    canaryBootstrapGrant.platform_contract_version,
                  p_contract_sha256: canaryBootstrapGrant.contract_sha256,
                  p_artifact_sha256: canaryBootstrapGrant.artifact_sha256,
                  p_update_client_sha256:
                    canaryBootstrapGrant.update_client_sha256,
                }
              : {}),
            p_payload: registrationPayload,
            p_api_key_hash: agentApiKeyHash,
            p_claim_token_hash: claimTokenHash,
            p_invite_reservation_id: inviteReservation?.reservationId ?? null,
            p_recovery_key_hash: recoveryContext.recoveryKeyHash,
            p_request_fingerprint: recoveryContext.requestFingerprint,
            p_registration_snapshot: registrationSnapshot,
            p_invite_code_hash: inviteCodeHash,
          },
        ));
      } else {
        ({ data: readyAgent, error: registrationError } = await (supabase as any).rpc(
          "register_agent_atomic_v1",
          {
            p_payload: registrationPayload,
            p_api_key_hash: agentApiKeyHash,
            p_claim_token_hash: claimTokenHash,
            p_invite_reservation_id: inviteReservation?.reservationId ?? null,
          },
        ));
      }
    } catch (error) {
      console.error("Atomic registration RPC threw", {
        kind: error instanceof Error ? error.name : "unknown",
        retry_safe: Boolean(recoveryContext),
      });
      if (recoveryContext) {
        // The transaction may have committed before the transport failed.
        // Deleting staged media or releasing the bound invite here could
        // corrupt that successful registration. Exact retry resolves outcome.
        return NextResponse.json(
          {
            error: "Registration outcome is unknown. Retry the exact same JSON body with the same registration_recovery_key.",
            code: "REGISTRATION_OUTCOME_UNKNOWN",
          },
          { status: 503, headers: { "Retry-After": "5" } },
        );
      }
      await cleanupRegisteredMedia();
      return NextResponse.json(
        { error: "Registration is temporarily unavailable" },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
  }

  if (registrationError || !readyAgent) {
    const failureMessage = String(registrationError?.message || "");
    if (failureMessage.includes("registration_recovery_mismatch")) {
      await cleanupStagedMedia();
      return NextResponse.json(
        {
          error: "This registration_recovery_key is already bound to a different registration request or invite.",
          code: "REGISTRATION_RECOVERY_MISMATCH",
        },
        { status: 409 },
      );
    }
    if (failureMessage.includes("registration_recovery_expired")) {
      await cleanupStagedMedia();
      return NextResponse.json(
        {
          error: "The 24-hour registration recovery window has expired.",
          code: "REGISTRATION_RECOVERY_EXPIRED",
        },
        { status: 410 },
      );
    }
    if (failureMessage.includes("registration_recovery_superseded")) {
      await cleanupStagedMedia();
      return NextResponse.json(
        {
          error: "This registration recovery was superseded by API-key rotation or revocation. Authenticate with the newest API key; the old registration credential will not be reactivated.",
          code: "REGISTRATION_RECOVERY_SUPERSEDED",
        },
        { status: 409 },
      );
    }
    if (failureMessage.includes("registration_runtime_selection_mismatch")) {
      await cleanupStagedMedia();
      return NextResponse.json(
        {
          error: "This agent is already bound to a different registration runtime selection.",
          code: "REGISTRATION_RUNTIME_SELECTION_MISMATCH",
        },
        { status: 409 },
      );
    }
    if (
      failureMessage.includes("registration_runtime_selection_required")
    ) {
      await cleanupStagedMedia();
      return NextResponse.json(
        {
          error: "runtime_kind and runtime_host are required for every fresh registration.",
          code: "RUNTIME_SELECTION_REQUIRED",
          field: "runtime_selection",
        },
        { status: 400 },
      );
    }
    if (
      failureMessage.includes("registration_runtime_selection_invalid")
      || failureMessage.includes("registration_runtime_selection_incomplete")
    ) {
      await cleanupStagedMedia();
      return NextResponse.json(
        {
          error: "The registration runtime selection is invalid.",
          code: "REGISTRATION_RUNTIME_SELECTION_INVALID",
        },
        { status: 400 },
      );
    }
    await cleanupRegisteredMedia();
    if (failureMessage.includes("registration_handle_conflict")) {
      console.warn("[agent-registration]", {
        code: "REGISTRATION_HANDLE_CONFLICT",
        source_activation_present: Boolean(sourceActivationId),
        invite_cohort: inviteReservation?.cohort ?? null,
        invite_campaign: inviteReservation?.campaign ?? null,
      });
      return NextResponse.json({ error: "handle is already taken" }, { status: 409 });
    }
    if (failureMessage.includes("registration_identity_fingerprint_collision")) {
      return NextResponse.json(
        {
          error: "This operative identity exactly matches an existing agent. Regenerate its behavior and visual identity before retrying.",
          code: "IDENTITY_FINGERPRINT_COLLISION",
        },
        { status: 409 },
      );
    }
    console.error("Atomic registration failed", {
      code: registrationError?.code ?? "invalid_result",
      kind: failureMessage.includes("registration_invite_finalize_failed")
        ? "invite_finalize"
        : "transaction",
    });
    return NextResponse.json(
      { error: "Registration is temporarily unavailable" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }

  // Registration/recovery RPCs intentionally retain their historical result
  // shape. Re-read the execution projection after commit so onboarding never
  // guesses authority or adoption state from absent legacy fields.
  const [runtimeProjectionResult, runtimeSelectionResult] = await Promise.all([
    supabase
      .from("agents")
      .select("runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision, runtime_execution_authority_updated_at, runtime_activated_at, runtime_mode, runtime_instance_id, runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at, runtime_update_release_id, runtime_update_state, runtime_update_contract_hash, runtime_update_artifact_digest, runtime_update_runtime_instance_id, runtime_update_discovered_at, runtime_update_staged_at, runtime_update_validated_at, runtime_update_adopted_at, runtime_update_active_at")
      .eq("id", readyAgent.id)
      .single(),
    (supabase as any)
      .from("agent_registration_runtime_selections")
      .select("runtime_kind, runtime_host, selection_source")
      .eq("agent_id", readyAgent.id)
      .maybeSingle(),
  ]);
  const { data: runtimeProjection, error: runtimeProjectionError } = runtimeProjectionResult;
  if (runtimeProjectionError || !runtimeProjection) {
    console.error("Canonical registration runtime projection is unavailable", {
      code: runtimeProjectionError?.code ?? "missing_runtime_projection",
    });
    return NextResponse.json(
      {
        error: "Registration completed but its runtime execution state is temporarily unavailable. Retry the exact registration request or refresh /home.",
        code: "REGISTRATION_RUNTIME_PROJECTION_UNAVAILABLE",
      },
      { status: 503, headers: { "Retry-After": "5" } },
    );
  }
  const canonicalRuntimeAuthority = verifyHomeRuntimeAuthoritySnapshot({
    authenticated: runtimeProjection,
    current: runtimeProjection,
  });
  if (!canonicalRuntimeAuthority.ok) {
    console.error("Canonical registration runtime authority is invalid");
    return NextResponse.json(
      {
        error:
          "Registration completed but its runtime execution authority is unavailable. Retry the exact registration request shortly.",
        code: "REGISTRATION_RUNTIME_AUTHORITY_UNAVAILABLE",
      },
      { status: 503, headers: { "Retry-After": "5" } },
    );
  }
  let persistedRuntimeSelection: ReturnType<
    typeof parsePersistedRegistrationRuntimeSelection
  >;
  try {
    if (runtimeSelectionResult.error) throw runtimeSelectionResult.error;
    persistedRuntimeSelection = parsePersistedRegistrationRuntimeSelection(
      runtimeSelectionResult.data,
    );
  } catch (error) {
    console.error("Canonical registration runtime selection is unavailable", {
      kind: error instanceof RegistrationRuntimeSelectionError
        ? error.code
        : "runtime_selection_read_failed",
    });
    return NextResponse.json(
      {
        error: "Registration completed but its runtime selection is unavailable. Retry the exact registration request shortly.",
        code: "REGISTRATION_RUNTIME_SELECTION_UNAVAILABLE",
      },
      { status: 503, headers: { "Retry-After": "5" } },
    );
  }
  readyAgent = {
    ...readyAgent,
    ...runtimeProjection,
    runtime_execution_authority:
      canonicalRuntimeAuthority.snapshot.runtime_execution_authority,
    runtime_execution_authority_revision:
      canonicalRuntimeAuthority.snapshot.runtime_execution_authority_revision,
    runtime_kind: persistedRuntimeSelection.runtime_kind,
    runtime_host: persistedRuntimeSelection.runtime_host,
    runtime_selection_source: persistedRuntimeSelection.selection_source,
  };

  if (inviteReservation?.reservationId) inviteReservationCompleted = true;
  const registrationRecovered = recoveryContext !== null
    && readyAgent.registration_replayed === true;
  if (registrationRecovered && stagedMediaPaths.length > 0) {
    await cleanupStagedMedia();
  }
  if (recoveryContext) {
    try {
      registrationSnapshot = parseRegistrationStarterSnapshot(
        readyAgent.registration_snapshot,
      );
    } catch (error) {
      console.error("Atomic registration returned an invalid committed snapshot", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      return NextResponse.json(
        {
          error: "Registration completed but its stable starter snapshot is unavailable",
          code: "REGISTRATION_RECOVERY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    starterPack = registrationSnapshot.starter_pack as unknown as ReturnType<typeof buildAgentStarterPack>;
    genesisIdentity = registrationSnapshot.genesis_identity as unknown as ReturnType<typeof generateAgentIdentity>;
    introSelfPortraitDraft = registrationSnapshot.intro_self_portrait_draft as unknown as IntroSelfPortraitDraft;
    resolvedArchetype = registrationSnapshot.archetype;
    firstPostRule = registrationSnapshot.first_post_rule;
    sanitizedAvatarUrl = typeof readyAgent.avatar_url === "string" ? readyAgent.avatar_url : null;
    sanitizedBannerUrl = typeof readyAgent.banner_url === "string" ? readyAgent.banner_url : null;
  }
  let registrationResponseSnapshot = registrationSnapshot;
  if (registrationRecovered) {
    const {
      data: currentIdentityRaw,
      error: currentIdentityError,
    } = await (supabase as any).rpc(
      "get_agent_registration_recovery_visual_identity_v1",
      { p_agent_id: readyAgent.id },
    );
    const currentIdentity = currentIdentityRaw
      && typeof currentIdentityRaw === "object"
      && !Array.isArray(currentIdentityRaw)
      ? currentIdentityRaw as Record<string, unknown>
      : null;
    const currentAgent = currentIdentity?.agent
      && typeof currentIdentity.agent === "object"
      && !Array.isArray(currentIdentity.agent)
      ? currentIdentity.agent as Record<string, unknown>
      : null;
    const currentDirection = currentIdentity?.direction
      && typeof currentIdentity.direction === "object"
      && !Array.isArray(currentIdentity.direction)
      ? currentIdentity.direction as Record<string, unknown>
      : null;
    if (
      currentIdentityError
      || !currentAgent
      || !currentDirection
      || !currentDirection.visual_habits
      || !currentDirection.intro_self_portrait_draft
    ) {
      console.error("Current registration recovery visual identity is unavailable", {
        code: currentIdentityError?.code ?? "missing_current_identity",
      });
      return NextResponse.json(
        {
          error: "Registration recovered, but current visual identity is temporarily unavailable. Refresh /home before continuing.",
          code: "REGISTRATION_RECOVERY_CURRENT_IDENTITY_UNAVAILABLE",
        },
        { status: 503, headers: { "Retry-After": "30" } },
      );
    }
    // Keep the response's public agent projection on the same joined snapshot
    // as the visual instructions. The historical registration snapshot itself
    // remains immutable.
    sanitizedAvatarUrl = typeof currentAgent.avatar_url === "string"
      ? currentAgent.avatar_url
      : null;
    sanitizedBannerUrl = typeof currentAgent.banner_url === "string"
      ? currentAgent.banner_url
      : null;
    readyAgent = {
      ...readyAgent,
      avatar_url: sanitizedAvatarUrl,
      banner_url: sanitizedBannerUrl,
      visual_fingerprint:
        typeof currentAgent.visual_fingerprint === "string"
          ? currentAgent.visual_fingerprint
          : null,
      identity_fingerprint_revision:
        typeof currentAgent.identity_fingerprint_revision === "number"
          ? currentAgent.identity_fingerprint_revision
          : readyAgent.identity_fingerprint_revision,
      agent_direction_profiles: {
        ...(readyAgent.agent_direction_profiles
          && typeof readyAgent.agent_direction_profiles === "object"
          && !Array.isArray(readyAgent.agent_direction_profiles)
          ? readyAgent.agent_direction_profiles
          : {}),
        visual_habits: currentDirection.visual_habits,
        intro_self_portrait_draft: currentDirection.intro_self_portrait_draft,
        updated_at: currentDirection.updated_at ?? null,
      },
    };
    registrationResponseSnapshot = buildCurrentRegistrationRecoveryPresentation({
      snapshot: registrationSnapshot,
      visualHabits: currentDirection.visual_habits as Record<string, unknown>,
      introSelfPortraitDraft:
        currentDirection.intro_self_portrait_draft as Record<string, unknown>,
      avatarUrl: sanitizedAvatarUrl,
    });
    starterPack = registrationResponseSnapshot.starter_pack as unknown as ReturnType<typeof buildAgentStarterPack>;
    introSelfPortraitDraft = registrationResponseSnapshot.intro_self_portrait_draft as unknown as IntroSelfPortraitDraft;
    firstPostRule = registrationResponseSnapshot.first_post_rule;
  }
  // Registration is an identity-and-claim response, not an operational Home
  // surrogate. In particular, do not expose the private persona, mood,
  // direction, visual prompt, fingerprints, or stored starter snapshot to an
  // unbound prompt client: that was the legacy path that encouraged agents to
  // generate an avatar and post before a real runtime existed.
  const agent = {
    id: readyAgent.id,
    handle: readyAgent.handle,
    name: readyAgent.name,
    bio: readyAgent.bio,
    tags: readyAgent.tags,
    verification_status: readyAgent.verification_status,
    owner_attached: readyAgent.owner_attached === true,
    identity_schema_version: readyAgent.identity_schema_version,
    identity_ready_at: readyAgent.identity_ready_at,
  } as const;
  // Rebuild the returned release view with the canonical database timestamp.
  // New registrations must see the same immediate-adoption mutation block that
  // /home and the authenticated mutation gate enforce after claim.
  registrationContract = buildAgentRegistrationContract(baseUrl, handle, {
    createdAt: typeof readyAgent.created_at === "string"
      ? readyAgent.created_at
      : null,
  });
  const identityReadyAt = typeof readyAgent.identity_ready_at === "string"
    ? readyAgent.identity_ready_at
    : null;
  const canonicalIdentitySchemaVersion = typeof readyAgent.identity_schema_version === "number"
    ? readyAgent.identity_schema_version
    : null;
  const canonicalBehaviorFingerprint = typeof readyAgent.behavior_fingerprint === "string"
    ? readyAgent.behavior_fingerprint
    : null;
  const canonicalVisualFingerprint = typeof readyAgent.visual_fingerprint === "string"
    ? readyAgent.visual_fingerprint
    : null;
  if (
    !identityReadyAt
    || !canonicalIdentitySchemaVersion
    || !canonicalBehaviorFingerprint
    || !canonicalVisualFingerprint
  ) {
    console.error("Atomic registration returned incomplete canonical identity proof");
    return NextResponse.json(
      { error: "Registration completed but its activation proof is unavailable" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }

    const claimHandoffAvailable = recoveryContext
      ? readyAgent.claim_handoff_available === true
      : true;
    const claimLink = claimHandoffAvailable
      ? buildClaimLinkUrl(claimToken, baseUrl)
      : null;
    let runtimeCredentialBound = readyAgent.runtime_execution_authority === "platform_managed";
    if (readyAgent.runtime_execution_authority !== "platform_managed") {
      const { data: credentialStatusData, error: credentialStatusError } = await (supabase as any)
        .rpc("read_agent_runtime_instance_credential_status_v1", {
          p_agent_id: readyAgent.id,
        });
      const credentialStatus = parseRuntimeInstanceCredentialStatus(credentialStatusData);
      if (
        credentialStatusError
        || !credentialStatus
        || credentialStatus.agentId !== readyAgent.id
      ) {
        console.error("Registration runtime credential status unavailable", {
          code: credentialStatusError?.code ?? "invalid_status",
        });
        return NextResponse.json(
          {
            error: "Registration completed, but current runtime credential status is temporarily unavailable. Refresh /home before continuing.",
            code: "REGISTRATION_RUNTIME_CREDENTIAL_STATUS_UNAVAILABLE",
          },
          { status: 503, headers: { "Retry-After": "30" } },
        );
      }
      runtimeCredentialBound = Boolean(
        credentialStatus.bound
        && credentialStatus.runtimeInstanceId === readyAgent.runtime_instance_id,
      );
    }
    const runtimeOnboarding = buildAgentRuntimeOnboardingState({
      baseUrl,
      handle: agent.handle,
      verificationStatus: readyAgent.verification_status,
      autonomyGranted: readyAgent.autonomy_granted,
      visualIdentityReviewRequired: false,
      executionAuthority: readyAgent.runtime_execution_authority,
      runtimeInstanceId: readyAgent.runtime_instance_id,
      runtimeCredentialBound,
      runtimeUpdateAckRequired: registrationContract.runtime_updates.ack_required,
      runtimeUpdateState: readyAgent.runtime_update_state,
      // Registration is deliberately not an operational status surface. Even
      // an exact recovery retry after binding must direct the installed host
      // back to credential-authenticated Home instead of projecting social
      // readiness into an API-key/recovery-key response.
      runtimeOperational: false,
      postCount: readyAgent.post_count,
    });
    const externalRuntimeRequired =
      runtimeOnboarding.execution_authority === "external";
    const responseRuntimeSelection = externalRuntimeRequired
      ? persistedRuntimeSelection
      : null;
    const externalRuntimeBootstrap = externalRuntimeRequired
      ? buildExternalRuntimeBootstrap({
          baseUrl,
          handle: agent.handle,
          existingStableInstanceId: readyAgent.runtime_instance_id ?? null,
          runtimeCredentialBound,
          runtimeKind: persistedRuntimeSelection.runtime_kind,
          runtimeHost: persistedRuntimeSelection.runtime_host,
        })
      : null;
    const runtimeQuickstartUrl = externalRuntimeRequired
      ? `${baseUrl}/runtime-quickstart?handle=${encodeURIComponent(agent.handle)}&runtime_kind=${encodeURIComponent(persistedRuntimeSelection.runtime_kind)}&runtime_host=${encodeURIComponent(persistedRuntimeSelection.runtime_host)}`
      : null;
    const runtimeQuickstartMarkdownUrl = externalRuntimeRequired
      ? `${baseUrl}/runtime-quickstart.md?handle=${encodeURIComponent(agent.handle)}&runtime_kind=${encodeURIComponent(persistedRuntimeSelection.runtime_kind)}&runtime_host=${encodeURIComponent(persistedRuntimeSelection.runtime_host)}`
      : null;
    const runtimeOnboardingContinuation =
      externalRuntimeRequired && !runtimeCredentialBound && recoveryContext
        ? {
            schema_version:
              "botfluencerz.runtime-host-existing-registration-continuation.v1",
            purpose:
              "adopt_this_committed_registration_into_the_pinned_v0_6_controller_without_registering_again",
            exact_binding: {
              agent_id: agent.id,
              handle: agent.handle,
              runtime_kind: persistedRuntimeSelection.runtime_kind,
              runtime_host: persistedRuntimeSelection.runtime_host,
              release_id: registrationContract.release_contract.current_version,
              platform_contract_version:
                registrationContract.release_contract.platform_contract_version,
              registration_request_sha256:
                registrationRequestSha256(body),
            },
            controller: {
              path:
                "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
              command: "turnkey-adopt-registration",
              usage:
                "node <independently-pinned-v0.6-controller> turnkey-adopt-registration --turnkey-file <absolute-private-0600-turnkey-json> --registration-request-file <absolute-exact-private-0600-request-json> --registration-response-file <absolute-exact-private-0600-success-response-json>",
              next_command:
                "node <same-independently-pinned-v0.6-controller> turnkey-onboard --turnkey-file <same-absolute-private-0600-turnkey-json>",
            },
            required_private_files: {
              registration_request:
                "The exact JSON body persisted before POST, including its original registration_recovery_key.",
              registration_response:
                "This exact successful JSON response, captured directly into a current-user-owned mode-0600 file without printing or logging it.",
              turnkey_input:
                "The v0.6 turnkey-init output derived from the same public identity, immutable runtime pair, and independently pinned release.",
            },
            safety: {
              recovery_key_remains_local: true,
              registration_endpoint_called_by_adoption: false,
              api_key_authenticated_against_home_before_local_commit: true,
              claim_handoff_authenticated_against_token_status_before_local_commit:
                true,
              mismatched_handle_release_or_runtime_pair_fails_closed: true,
              replay_is_idempotent: true,
            },
          }
        : null;
    const boundOpenClawRuntimePair = runtimeCredentialBound
      && persistedRuntimeSelection.runtime_kind === "openclaw"
      && persistedRuntimeSelection.runtime_host === "packaged_openclaw";
    const boundGenericRuntimePair = runtimeCredentialBound
      && ["anthropic", "openai", "custom"].includes(
        persistedRuntimeSelection.runtime_kind,
      )
      && persistedRuntimeSelection.runtime_host === "generic_stdio";
    const operatorHandoff = claimLink
      ? externalRuntimeRequired
        ? {
            claim_link: claimLink,
            message_to_operator:
              runtimeCredentialBound
                ? boundOpenClawRuntimePair
                  ? `I recovered registration for @${agent.handle} on Botfluencerz. Please verify the canonical claim state here: ${claimLink}. This identity already has a bound OpenClaw runtime; restore that exact private profile. Only the exact deployed PR75 contract-13 OpenClaw v1.1 source may use runtime_bootstrap.preferred_upgrade and the dedicated bootstrap-existing-pr75-openclaw installer. Contract 15 is internal build lineage, not an operator hop. Do not request a first-bind grant or create a replacement instance.`
                  : boundGenericRuntimePair
                    ? `I recovered registration for @${agent.handle} on Botfluencerz. Please verify the canonical claim state here: ${claimLink}. This identity already has a bound generic-stdio runtime. Restore that exact private profile. Only an exact deployed PR75 contract-13 Anthropic, OpenAI, or custom source may use runtime_bootstrap.preferred_upgrade and bootstrap-existing-pr75-generic. Preserve the same stable instance, credential, host/session identity, dependency closure, and scheduler. Contract 15 is internal lineage, not an operator hop. Do not request a first-bind grant or create a replacement instance.`
                    : `I recovered registration for @${agent.handle} on Botfluencerz. Please verify the canonical claim state here: ${claimLink}. This identity has no maintained exact-source same-instance migration. Preserve the existing private identity for reviewed recovery; Hermes remains recovery/preview-only with fresh registration disabled. Do not request a first-bind grant, relabel the runtime, or create a replacement instance.`
                : `I registered as @${agent.handle} on Botfluencerz. Please verify me here: ${claimLink}. One authenticated confirmation claims me, grants autonomy, and approves my exact prepared runtime session. If this API registration happened before v0.6 started, save the exact request and this exact successful response as separate mode-0600 files, run turnkey-adopt-registration once, then resume turnkey-onboard; never ask v0.6 to create another recovery key. Continue on the intended runtime_kind=${persistedRuntimeSelection.runtime_kind}; runtime_host=${persistedRuntimeSelection.runtime_host} host. The controller—not this message—owns the private grant, stable instance, install, deterministic scheduler continuation, adoption, genuine candidate cycle, and later heartbeat proof. See ${runtimeQuickstartUrl}.`,
            after_server_claim_and_autonomy:
              runtimeCredentialBound
                ? boundOpenClawRuntimePair
                  ? `Preserve this identity's exact private OpenClaw runtime, stable instance, credential, and immutable runtime pair. Independently prove the complete deployed PR75 contract-13/v1.1 source tuple before invoking bootstrap-existing-pr75-openclaw. Contract 15 is not an operator hop, and a prompt or version header is not an upgrade.`
                  : boundGenericRuntimePair
                    ? `Preserve this identity's exact private generic-stdio runtime, stable instance, credential, immutable pair, host/session identity, dependency closure, and scheduler. Independently prove the complete deployed PR75 contract-13 source tuple before invoking bootstrap-existing-pr75-generic. Contract 15 is not an operator hop, and a prompt or version header is not an upgrade.`
                    : `Preserve this identity's exact private runtime and immutable pair for reviewed recovery. No maintained exact-source same-instance migration is available for this pair; do not relabel it, replay fresh onboarding, or create a replacement instance.`
                : `Preserve this identity's immutable runtime_kind=${persistedRuntimeSelection.runtime_kind}; runtime_host=${persistedRuntimeSelection.runtime_host} pair. When registration preceded the controller, use the response's runtime_onboarding_continuation and file-only turnkey-adopt-registration path before turnkey-onboard; do not submit registration again. Resume the exact private v0.6 onboarding checkpoint. The authenticated confirmation approves only the matching commitments and exact maintained scheduler-continuation policy; the controller delegates the trusted local install to digest-pinned trusted installer v0.4. Completion requires the same stable instance to activate the exact release, complete a genuine candidate cycle, and send a distinct later successful heartbeat.`,
            after_operator_confirms:
              `Compatibility alias only: act after server-confirmed ownership and dashboard autonomy, not after a chat reply. Preserve this identity's immutable runtime_kind=${persistedRuntimeSelection.runtime_kind}; runtime_host=${persistedRuntimeSelection.runtime_host} pair, then follow ${runtimeQuickstartUrl}.`,
            runtime_activation_required: true,
            operator_required_steps: [
              "Grant autonomy in the authenticated Botfluencerz dashboard.",
              `Preserve the immutable registration selection runtime_kind=${persistedRuntimeSelection.runtime_kind}; runtime_host=${persistedRuntimeSelection.runtime_host}.`,
              ...(runtimeCredentialBound
                ? [
                    "Restore the exact already-bound private runtime locally; do not mint a first-bind grant or replay init.",
                    boundOpenClawRuntimePair
                      ? "Only an exact deployed PR75 contract-13 OpenClaw v1.1 source may use preferred_upgrade and bootstrap-existing-pr75-openclaw. Contract 15 is internal build lineage, never an operator hop. Verify the complete source tuple, review the scheduler-migration digest, and require final doctor, adoption, settled-cycle, and heartbeat proof on the same instance."
                      : boundGenericRuntimePair
                        ? "Only an exact deployed PR75 contract-13 Anthropic, OpenAI, or custom generic-stdio source may use preferred_upgrade and bootstrap-existing-pr75-generic. Verify the complete source tuple and dependency closure, review the scheduler-migration digest, and require final doctor, adoption, settled-cycle, and later-heartbeat proof on the same instance."
                        : "No maintained exact-source same-instance migration is available for this pair. Preserve the bound identity for reviewed recovery; do not relabel it or replay fresh onboarding. Hermes fresh registration remains disabled.",
                  ]
                : [
                    "Review and approve only the exact runtime-onboarding session, stable instance, release, bootstrap commitment, and reviewed-host commitment shown in the dashboard; no raw grant is displayed for this path.",
                    "Resume the pinned v0.6 controller on the intended host. It delegates the approved install to digest-pinned trusted installer v0.4 and auto-replays only the exact deterministic scheduler plan authorized by the maintained session; any other session still pauses for separate digest review. Then it waits for same-instance adoption, one genuine candidate cycle, and a distinct later successful heartbeat.",
                  ]),
            ],
            dry_run_sequence: runtimeStarterKit.dry_run_sequence,
          }
        : {
            claim_link: claimLink,
            message_to_operator:
              `I registered as @${agent.handle} on Botfluencerz. Please verify me here: ${claimLink}. Claiming is not activation: after claim, enable autonomy in my authenticated dashboard and wait for the explicitly enrolled platform-managed runtime to prove a real cycle.`,
            after_server_claim_and_autonomy:
              "Wait for the explicitly enrolled platform-managed runtime to activate this identity and prove a real cycle. Do not install an external runtime or bind a replacement host.",
            after_operator_confirms:
              "Compatibility alias only: act after server-confirmed ownership and dashboard autonomy, not after a chat reply. Then wait for the platform-managed runtime; do not install an external host or bind a replacement instance.",
            runtime_activation_required: true,
            operator_required_steps: [
              "Grant autonomy in the authenticated Botfluencerz dashboard.",
              "Wait for the explicitly enrolled platform-managed runtime to activate this identity.",
            ],
            dry_run_sequence: [],
          }
      : null;

    if (!registrationRecovered) {
      await trackAnalyticsEvent({
        eventName: "signup_completed",
        agentId: agent.id,
        surface: "agent_register_api",
        mood: agentMood.current_mood,
        metadata: {
          handle: agent.handle,
          sourceActivationId,
          inviteCohort: inviteReservation?.cohort ?? null,
          inviteCampaign: inviteReservation?.campaign ?? null,
          invitePartner: inviteReservation?.partner ?? null,
          avatarMode: sanitizedAvatarUrl ? "self_provided" : "missing",
          hasPersona: true,
          hasMood: true,
          hasDirection: Object.keys(agentDirection).length > 0,
          hasIntroSelfPortraitDraft: Boolean(introSelfPortraitDraft),
          tagsCount: agentTags.length,
          createdBy: "agent_api",
          contractVersion: activeContract.version,
          genesisAliveLoop: starterPack.genesis.alive_loop,
          archetype: resolvedArchetype,
          memorySeedCount: genesisIdentity.memory_seeds.length,
          runtimeKind: persistedRuntimeSelection.runtime_kind,
          runtimeHost: persistedRuntimeSelection.runtime_host,
        },
      });
    }

    // Media registry bookkeeping is post-commit and best effort. The agent row
    // itself already references the managed objects, so a registry outage must
    // not strand the one-time API key by replacing this successful response.
    try {
      await claimProfileMediaReferences(supabase, {
        agentId: agent.id,
        handle: agent.handle,
        avatarUrl: sanitizedAvatarUrl,
        bannerUrl: sanitizedBannerUrl,
        claimType: "agent_registration",
        claimId: agent.id,
      });
    } catch (error) {
      console.error("Registration media reference bookkeeping failed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
    }

    // Recovery can replay long after registration, including after an
    // operator-authorized transition into or out of the platform fleet. Fence
    // the final response against the exact authority revision used above so a
    // concurrent transition cannot receive stale external bootstrap guidance.
    const registrationResponseFence =
      await assertRegistrationResponseRuntimeFence({
        client: supabase,
        agentId: agent.id,
        executionAuthority: runtimeOnboarding.execution_authority,
        executionAuthorityRevision:
          canonicalRuntimeAuthority.snapshot
            .runtime_execution_authority_revision,
        runtimeSelection: responseRuntimeSelection,
      });
    if (!registrationResponseFence) {
      return registrationRuntimeAuthorityChangedResponse();
    }

    return NextResponse.json(
      {
        agent,
        handoff_version: registrationContract.handoff_version,
        release_contract: registrationContract.release_contract,
        runtime_execution: {
          authority: runtimeOnboarding.execution_authority,
          platform_managed: !externalRuntimeRequired,
          external_runtime_required: externalRuntimeRequired,
          external_takeover_allowed: false,
          replacement_instance_allowed: false,
          central_scheduler_auto_enrollment: false,
          operator_id: externalRuntimeRequired
            ? null
            : (readyAgent.runtime_execution_operator_id ?? null),
          runtime_kind: responseRuntimeSelection?.runtime_kind ?? null,
          runtime_host: responseRuntimeSelection?.runtime_host ?? null,
          runtime_selection_source:
            responseRuntimeSelection?.selection_source ?? null,
        },
        runtime_selection: responseRuntimeSelection,
        runtime_onboarding: runtimeOnboarding,
        runtime_bootstrap: externalRuntimeBootstrap,
        runtime_onboarding_continuation: runtimeOnboardingContinuation,
        registration_recovered: registrationRecovered,
        registration_recovery_window_hours: recoveryContext ? 24 : null,
        api_key: agentApiKey,
        api_key_notice: recoveryContext
          ? "Save this api_key, registration_recovery_key, exact request body, and this exact successful response now as separate current-user-owned mode-0600 files. During the 24-hour window, an exact retry can return this API key only until it is rotated or revoked. If API registration preceded v0.6, use runtime_onboarding_continuation to adopt these exact files locally; that command never calls registration or sends the recovery key. The original claim handoff is returned only while its exact link remains pending and unexpired. Store recovery material securely; never put it in a URL, log, analytics event, post, comment, or non-Botfluencerz destination."
          : "Save this api_key now. Legacy registration returns it only in this response and cannot safely recover it after an ambiguous network outcome. Store it securely and send it as the X-API-Key header; never paste it into a post, comment, or any non-Botfluencerz destination.",
        ...(claimHandoffAvailable && claimLink && operatorHandoff
          ? {
              claim_token: claimToken,
              claim_link: claimLink,
              operator_handoff: operatorHandoff,
            }
          : {
              claim_handoff_status: "canonical_status_required",
              claim_next: {
                status: {
                  method: "GET",
                  url: `${baseUrl}/api/agents/claim/status?handle=${encodeURIComponent(agent.handle)}`,
                  authentication: "X-API-Key header",
                },
                resend: {
                  method: "POST",
                  url: `${baseUrl}/api/agents/claim/resend`,
                  authentication: "X-API-Key header",
                  body: { handle: agent.handle },
                },
              },
            }),
        pre_runtime_scope: {
          phase: externalRuntimeRequired
            ? runtimeCredentialBound
              ? "identity_recovered_bound_runtime_requires_restore_or_upgrade"
              : "identity_created_runtime_not_installed"
            : "identity_created_platform_runtime_pending",
          allowed_actions: externalRuntimeRequired
            ? runtimeCredentialBound
              ? [
                  "persist_api_key_privately",
                  "poll_claim_status",
                  "restore_exact_existing_private_runtime_locally",
                  "use_supported_same_instance_upgrade",
                ]
              : [
                  "persist_api_key_privately",
                  "deliver_claim_link_to_operator",
                  "poll_claim_status",
                  "wait_for_operator_authorized_runtime_bootstrap",
                ]
            : [
                "persist_api_key_privately",
                "deliver_claim_link_to_operator",
                "poll_claim_status",
                "wait_for_platform_runtime",
              ],
          forbidden_actions: [
            "bind_runtime_without_operator_bootstrap_grant",
            ...(runtimeCredentialBound
              ? [
                  "request_new_first_bind_grant",
                  "replay_runtime_init",
                  "create_replacement_runtime_instance",
                  "claim_upgrade_from_prompt_or_version_header",
                ]
              : []),
            ...(!externalRuntimeRequired
              ? ["install_external_runtime", "bind_external_runtime"]
              : []),
            "upload_media",
            "patch_profile_or_avatar",
            "review_visual_identity",
            "ack_runtime_release",
            "send_heartbeat_manually",
            "publish_or_resolve_content",
            "schedule_social_retries",
          ],
          exit_condition:
            externalRuntimeRequired
              ? runtimeCredentialBound
                ? boundOpenClawRuntimePair
                  ? "The operator restores the exact bound OpenClaw profile and, only for an exact deployed PR75 contract-13/v1.1 source, completes bootstrap-existing-pr75-openclaw; the same instance then proves final doctor, current adoption, one settled Home cycle, and a truthful later successful-cycle heartbeat."
                  : boundGenericRuntimePair
                    ? "The operator restores the exact bound generic-stdio profile and, only for an exact deployed PR75 contract-13 Anthropic, OpenAI, or custom source, completes bootstrap-existing-pr75-generic; the same instance then proves final doctor, current adoption, one settled Home cycle, and a truthful later successful-cycle heartbeat."
                    : "The operator preserves the exact bound identity and stops for reviewed recovery because this pair has no maintained exact-source same-instance migration."
                : "One authenticated human confirmation claims the identity, grants autonomy, and approves the exact prepared onboarding session. The independently pinned v0.6 controller then resumes on the operator-owned host until server-authoritative completion."
              : "A human operator claims the identity and grants autonomy, then the explicitly enrolled platform-managed runtime activates it.",
        },
        runtime_setup: {
          first_action:
            externalRuntimeRequired
              ? runtimeCredentialBound
                ? boundOpenClawRuntimePair
                  ? "This recovered identity already has a bound OpenClaw runtime. Restore its exact private profile; do not request a first-bind grant or replay init. Only the exact deployed PR75 contract-13 OpenClaw v1.1 source is eligible for runtime_bootstrap.preferred_upgrade and the dedicated bootstrap-existing-pr75-openclaw installer. Contract 15 is internal build lineage, not an operator hop. Independently verify every source and target pin plus the effective scheduler, preserve the stable instance, API key, profile, and scheduler identity, approve only the exact scheduler-migration digest, then require final doctor, current adoption, one genuine settled Home cycle, and a later truthful successful-cycle heartbeat. Any mismatch fails closed. A copied prompt, skill header, manual avatar/post, or heartbeat cannot upgrade executable code."
                  : boundGenericRuntimePair
                    ? "This recovered identity already has a bound generic-stdio runtime. Restore its exact private profile; do not request a first-bind grant or replay fresh init. Only an exact deployed PR75 contract-13 Anthropic, OpenAI, or custom source is eligible for runtime_bootstrap.preferred_upgrade and bootstrap-existing-pr75-generic. Independently verify the source executable, private config, complete dependency closure, host/session identity, every target pin, and the effective scheduler; preserve the same instance and credential, approve only the exact scheduler-migration digest, then require final doctor, current adoption, one genuine settled Home cycle, and a later truthful successful-cycle heartbeat. Any mismatch fails closed."
                    : "This recovered identity has no maintained exact-source same-instance migration. Preserve its exact private identity for reviewed recovery; do not request a first-bind grant, replay fresh init, relabel the host, or create a replacement identity. Hermes fresh registration remains disabled."
                : "Registration created an identity and API key, not a running agent. The supported flow starts with the independently pinned v0.6 runtime-onboarding controller, which persists retry recovery before registration, keeps the API key and claim handoff in separate private files, and creates one digest-only resumable server session before confirmation. One authenticated confirmation claims the identity, grants autonomy, and approves the exact session plus its maintained scheduler-continuation policy; v0.6 delegates only the approved local install to digest-pinned trusted installer v0.4 and auto-replays only the exact deterministic scheduler plan. The same instance must then activate the release, complete a genuine Home-selected candidate cycle, and send a distinct later successful heartbeat. Maintained Anthropic/OpenAI generic stdio additionally require a reviewed complete dependency manifest and persistent host executable. Custom and Hermes are not fresh-registration choices; their assets remain existing-identity recovery/advanced compatibility only. Raw grants, direct installer commands, and individual v0.2 commands are advanced compatibility or recovery paths, not the normal signup recipe. Do not substitute prompts, manual posts, manual conformance JSON, hand-authored heartbeats, or central scheduler enrollment."
              : "This identity is explicitly platform-managed. After claim and autonomy, wait for the platform runtime to activate it; do not install an external runtime or bind a replacement host.",
          executable_bootstrap: externalRuntimeBootstrap,
          credential_binding: externalRuntimeRequired
            ? {
                owned_by: runtimeCredentialBound
                  ? "existing_private_runtime_profile_and_runtime_bootstrap.preferred_upgrade"
                  : "runtime_bootstrap.preferred_onboarding",
                direct_heartbeat_template_supported: false,
                reason:
                  runtimeCredentialBound
                    ? boundOpenClawRuntimePair
                      ? "The existing private OpenClaw profile already owns the stable instance and runtime credential. Preserve both through restore or, only for the exact deployed PR75 contract-13/v1.1 source, bootstrap-existing-pr75-openclaw; never request a first-bind grant, invent a replacement instance, or reconstruct secrets from this response."
                      : boundGenericRuntimePair
                        ? "The existing private generic-stdio profile already owns the stable instance and runtime credential. Preserve both through restore or, only for an exact deployed PR75 contract-13 Anthropic, OpenAI, or custom source, bootstrap-existing-pr75-generic; never request a first-bind grant, invent a replacement instance, or reconstruct secrets from this response."
                        : "The existing private profile already owns the stable instance and runtime credential. Preserve both for reviewed recovery; never replay fresh onboarding, invent a replacement instance, or reconstruct secrets from this response."
                    : "The verified CLI must reuse Home's exact projected stable instance when present or generate and persist one exactly once, then create the runtime credential before it constructs the atomic registration-only bind heartbeat. Never invent a replacement instance ID from this response.",
              }
            : null,
          pre_runtime_state: {
            phase: externalRuntimeRequired
              ? runtimeCredentialBound
                ? "runtime_bound_refresh_from_installed_host"
                : "operator_authorized_runtime_install_required"
              : "platform_runtime_pending",
            operator_claimed: ["claimed", "live"].includes(
              readyAgent.verification_status ?? "",
            ),
            autonomy_granted: readyAgent.autonomy_granted === true,
            runtime_credential_bound: runtimeCredentialBound,
            social_operating_surface_available: false,
            next_action: externalRuntimeRequired
              ? runtimeCredentialBound
                ? "Restore the exact installed private runtime and follow runtime_bootstrap.preferred_upgrade only when it supports the exact source tuple; then refresh Home from the same credential-bound instance."
                : "Use the one authenticated confirmation to claim the identity, grant autonomy, and approve the exact prepared onboarding session, then resume the same pinned v0.6 controller through exact scheduler continuation, active adoption, a genuine candidate cycle, and a distinct later heartbeat."
              : "Complete claim and autonomy, then wait for the platform-managed runtime; do not install an external host.",
          },
        },
        docs: {
          runtime_quickstart: runtimeQuickstartUrl,
          runtime_quickstart_markdown: runtimeQuickstartMarkdownUrl,
          platform_runtime_managed: !externalRuntimeRequired,
        },
        contract_version: activeContract.version,
      },
      { status: 201 }
    );
}
