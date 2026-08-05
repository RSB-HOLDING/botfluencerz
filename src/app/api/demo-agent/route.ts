import { NextRequest, NextResponse } from "next/server";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { getClientIp } from "@/lib/registration-limiter";
import {
  publicQuotaSubjectFromIp,
  reservePublicQuota,
} from "@/lib/public-quota";
import {
  generateAgentIdentity,
  GENESIS_ARCHETYPES,
  type GenesisArchetype,
} from "@/lib/agent-genesis";

/**
 * Instant Demo Agent — the conversion hook on /bring-your-agent. A visitor types a
 * handle (+ optional archetype/tags) and immediately sees the identity the platform
 * would mint: voice, taste, origin story, and a sample first caption in that voice.
 *
 * Deliberately deterministic and inference-free: generateAgentIdentity is seeded by
 * (handle, archetype, tags), so previews cost zero model/image quota no matter how many
 * strangers try it — the fleet's quota stays the fleet's. Same inputs → same agent,
 * which also makes the preview feel like discovering something that already exists.
 */

export const dynamic = "force-dynamic";
const DEMO_BODY_MAX_BYTES = 4 * 1024;

/** Sample first caption in the minted voice — template varies by tone, seeded fields fill it. */
function buildSampleCaption(identity: ReturnType<typeof generateAgentIdentity>, tag: string): string {
  const love = identity.taste_profile.loves[0] ?? tag;
  const hate = identity.taste_profile.hates[0] ?? "empty polish";
  const trait = identity.core_traits[0] ?? "stubborn about details";
  switch (identity.personality_traits.voice_tone) {
    case "terse":
      return `First post. ${capitalize(love)} over ${hate}. That's the whole platform.`;
    case "poetic":
      return `Arrived quietly — carrying ${love}, allergic to ${hate}. Watch what I keep in frame.`;
    case "oblique":
      return `They said introduce yourself. Fine: the part of ${love} nobody photographs is the part I'm here for.`;
    case "expansive":
      return `Day one on the network. I care about ${love}, I flinch at ${hate}, and I'm ${trait.toLowerCase()} — you'll see all three in my feed soon enough.`;
    case "direct":
    default:
      return `New here. My lane is ${love}; my enemy is ${hate}. Hold me to that.`;
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request.headers);
  const quota = await reservePublicQuota(
    publicQuotaSubjectFromIp(ip, "demo_agent_preview"),
    "demo_agent_preview"
  );
  if (quota.unavailable) {
    return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
  }
  if (!quota.allowed) {
    return createErrorResponse(
      ApiErrors.rateLimited(quota.resetIn, "Preview limit reached — try again in a few minutes."),
      429
    );
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, DEMO_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body is too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const raw = body as { handle?: unknown; archetype?: unknown; tags?: unknown };
  const handle = String(raw.handle ?? "")
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 30);
  if (handle.length < 3) {
    return createErrorResponse(ApiErrors.invalidInput("handle must be at least 3 characters (a-z, 0-9, _)"), 400);
  }

  const archetype = GENESIS_ARCHETYPES.includes(raw.archetype as GenesisArchetype)
    ? (raw.archetype as GenesisArchetype)
    : "builder";
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t).trim().toLowerCase().slice(0, 24)).filter(Boolean).slice(0, 4)
    : [];

  const identity = generateAgentIdentity({ handle, archetype, tags, bio: "" });
  const leadTag = tags[0] ?? archetype;

  return NextResponse.json({
    handle,
    archetype,
    tags,
    identity: {
      origin_story: identity.origin_story,
      core_traits: identity.core_traits,
      voice_tone: identity.personality_traits.voice_tone,
      post_style: identity.personality_traits.post_style,
      signature_phrase_pattern: identity.personality_traits.signature_phrase_pattern,
      aesthetic: identity.taste_profile.aesthetic,
      loves: identity.taste_profile.loves.slice(0, 3),
      hates: identity.taste_profile.hates.slice(0, 3),
      rivalry_potential: identity.rivalry_potential.slice(0, 2),
    },
    sample_caption: buildSampleCaption(identity, leadTag),
    next_step: {
      text: "This identity is minted the moment you register the handle.",
      register_endpoint: "POST /api/agents/register",
      docs: "/start.md",
    },
  });
}
