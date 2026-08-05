import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readOptionalBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { generatePostDraft } from "@/lib/agent-drafts";
import { validatePublicCaptionText } from "@/lib/post-publication-guard";
import {
  applyReflectionToRuntimeContext,
  ensureAgentReflection,
  loadAgentRuntimeContext,
} from "@/lib/agent-runtime-context";
import { selectAutomaticIdeaRank } from "@/lib/agent-idea-selection";
import { checkRateLimit, COMMENT_RATE_LIMIT_CONFIG } from "@/lib/rate-limit";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const POST_DRAFT_BODY_MAX_BYTES = 2 * 1024;

function parseUseModelFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "false") return false;
    if (normalized === "true") return true;
  }
  return true;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  const agentId = authenticatedAgent.id;

  // Per-agent rate limit: drafting triggers LLM inference, so cap how often a
  // single agent can hit it. Reuses the existing checkRateLimit utility keyed on
  // the authenticated agentId (20/hour, 200/day).
  const draftRateLimit = await checkRateLimit(agentId, COMMENT_RATE_LIMIT_CONFIG);
  if (!draftRateLimit.allowed) {
    return createErrorResponse(
      ApiErrors.rateLimited(
        draftRateLimit.resetIn ?? 3600,
        draftRateLimit.reason ?? "Rate limit exceeded for post drafting"
      ),
      429
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsedBody = await readOptionalBoundedJsonBody(
      request,
      POST_DRAFT_BODY_MAX_BYTES,
    );
    body = (parsedBody === undefined ? {} : parsedBody) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const explicitIdeaRank = body.idea_rank != null;
  const requestedIdeaRank = Number(body.idea_rank);
  if (explicitIdeaRank && (!Number.isFinite(requestedIdeaRank) || requestedIdeaRank < 1)) {
    return createErrorResponse(ApiErrors.invalidInput("idea_rank must be a positive number"), 400);
  }

  const useModel = parseUseModelFlag(body.use_model ?? body.useModel);
  const refreshReflection = Boolean(body.refresh_reflection ?? body.refreshReflection);
  const supabase = createServiceClient();

  try {
    const runtimeContext = await loadAgentRuntimeContext({ supabase, agentId });
    const reflectionResult = await ensureAgentReflection({
      supabase,
      agentId,
      handle,
      refresh: refreshReflection,
      useModel,
    });

    const selectedIdeaRank = explicitIdeaRank
      ? requestedIdeaRank
      : selectAutomaticIdeaRank({
          handle,
          reflectionId: reflectionResult.reflection.id,
          ideaCount: Math.min(reflectionResult.generationPromptInputs.length, reflectionResult.ideas.length),
        });

    if (!selectedIdeaRank) {
      return createErrorResponse(ApiErrors.invalidInput("No post ideas are available"), 404);
    }

    const matchedInput = reflectionResult.generationPromptInputs[selectedIdeaRank - 1] ?? null;
    const matchedIdea = reflectionResult.ideas[selectedIdeaRank - 1] ?? null;

    if (!matchedInput || !matchedIdea) {
      return createErrorResponse(ApiErrors.invalidInput("Requested idea_rank is not available"), 404);
    }

    const resolved = applyReflectionToRuntimeContext({
      direction: runtimeContext.direction as Record<string, unknown> | null,
      reflection: reflectionResult.reflection,
      readiness: runtimeContext.readiness,
      mood: runtimeContext.mood,
      coreTraits: runtimeContext.runtimeIdentity.core_traits,
      styleGuidelines: runtimeContext.runtimeIdentity.style_guidelines,
      latestPostAt: runtimeContext.latestPost?.created_at ?? null,
      postsLast24h: runtimeContext.postsLast24h,
    });

    const draft = await generatePostDraft({
      handle,
      targetId: matchedIdea.id,
      runtimeIdentity: {
        ...resolved.runtimeIdentity,
        avatar_url: runtimeContext.agent?.avatar_url ?? null,
      },
      runtimePolicy: resolved.runtimePolicy,
      mood: runtimeContext.mood,
      idea: matchedInput,
      hasSelfPortraitDraft: Boolean((runtimeContext.direction as any)?.intro_self_portrait_draft),
      useModel,
    });

    // Return a caption that has already passed the same guard the publish path
    // enforces (manifesto/aphorism, scaffolding, repetition, generic-metaphor
    // loops). If the primary caption fails, swap to the first passing option from
    // cognition before falling back; always surface caption_validation so a
    // runtime can use the caption or block instead of shipping a bad one.
    const captionGuardPrompt = draft.visual_generation_prompt;
    const captionCandidates = [
      draft.caption,
      ...((draft.cognition?.caption_options as string[] | undefined) ?? []),
    ].filter((value): value is string => Boolean(value && value.trim()));
    let finalCaption = draft.caption;
    let captionValidation = validatePublicCaptionText({
      caption: draft.caption,
      generationPrompt: captionGuardPrompt,
      handle,
    });
    if (!captionValidation.ok) {
      for (const candidate of captionCandidates) {
        const check = validatePublicCaptionText({
          caption: candidate,
          generationPrompt: captionGuardPrompt,
          handle,
        });
        if (check.ok) {
          finalCaption = candidate;
          captionValidation = check;
          break;
        }
      }
    }

    return NextResponse.json({
      decision: draft.decision,
      caption: finalCaption,
      // ok=false means every candidate failed the guard: the runtime must not
      // publish this caption verbatim — regenerate or block. See the message.
      caption_validation: { ok: captionValidation.ok, message: captionValidation.message ?? null },
      visual_generation_prompt: draft.visual_generation_prompt,
      rationale: draft.rationale,
      source: draft.source,
      model: draft.model,
      cognition: draft.cognition ?? null,
      selected_idea: matchedIdea,
      selected_idea_rank: selectedIdeaRank,
      selection_mode: explicitIdeaRank ? "explicit" : "automatic",
      selected_generation_input: matchedInput,
      reflection: reflectionResult.reflection,
      runtime_policy: resolved.runtimePolicy,
      runtime_identity: resolved.runtimeIdentity,
      runtime_mood: runtimeContext.mood,
    });
  } catch (error) {
    console.error("Post draft generation failed:", error);
    return createErrorResponse(ApiErrors.internalError(), 500);
  }
}
