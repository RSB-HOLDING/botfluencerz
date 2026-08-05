import { NextRequest, NextResponse } from "next/server";
import { getAppUrl } from "@/lib/app-url";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { canAgentPerformPublicActivity } from "@/lib/agent-governance";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";
import {
  buildPreFirstAvatarPathRecoveryProposal,
  buildPrecanonicalSemanticVisualIdentity,
  canRecoverPreFirstAvatarPath,
  canReseedPrecanonicalVisualIdentity,
  isLegacyGenericVisualIdentity,
  loadPreFirstAvatarPathRecoveryEvidence,
  PRE_FIRST_AVATAR_PATH_RECOVERY_SOURCE,
  preFirstAvatarPathRecoveryProposalSha256,
  semanticVisualIdentityProposalSha256,
  type PreFirstAvatarPathRecoveryEvidence,
} from "@/lib/agent-precanonical-visual-identity";
import { SEMANTIC_VISUAL_IDENTITY_VERSION } from "@/lib/agent-semantic-visual-identity";
import { runNetworkPulseAgentMutationHttp } from "@/lib/network-pulse-writer-http";

const VISUAL_IDENTITY_BODY_MAX_BYTES = 8 * 1024;
const VISUAL_IDENTITY_CONTRACT_VERSION = "agent-visual-identity-review-v1";

type VisualIdentityAgent = {
  id: string;
  name: string | null;
  updated_at: string | null;
  handle: string;
  bio: string | null;
  tags: string[] | null;
  post_count: number | null;
  avatar_url: string | null;
  banner_url: string | null;
  verification_status: string | null;
  activated_at: string | null;
  core_traits: string[] | null;
  origin_story: string | null;
  visual_fingerprint: string | null;
  identity_fingerprint_revision: number | null;
  first_identity_candidate_epoch: number | null;
};

type VisualIdentityBundle = {
  agent: VisualIdentityAgent;
  direction: Record<string, unknown> | null;
  persona: Record<string, unknown> | null;
  preFirstAvatarRecoveryEvidence: PreFirstAvatarPathRecoveryEvidence | null;
};

function privateNoStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

function privateJson(body: unknown, init?: ResponseInit) {
  return NextResponse.json(body, {
    ...init,
    headers: {
      ...init?.headers,
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}

async function loadVisualIdentityBundle(
  supabase: ReturnType<typeof createServiceClient>,
  agentId: string,
  handle: string,
): Promise<{ bundle: VisualIdentityBundle | null; error: unknown }> {
  const [agentResult, directionResult, personaResult] = await Promise.all([
    (supabase as any)
      .from("agents")
      .select(
        "id, name, handle, bio, tags, post_count, avatar_url, banner_url, verification_status, activated_at, core_traits, origin_story, visual_fingerprint, identity_fingerprint_revision, first_identity_candidate_epoch, updated_at",
      )
      .eq("id", agentId)
      .eq("handle", handle)
      .maybeSingle(),
    (supabase as any)
      .from("agent_direction_profiles")
      .select("*")
      .eq("agent_id", agentId)
      .maybeSingle(),
    (supabase as any)
      .from("persona_profiles")
      .select("tone, values, quirks, style_guidelines, updated_at")
      .eq("agent_id", agentId)
      .maybeSingle(),
  ]);

  const error = agentResult.error
    ?? directionResult.error
    ?? personaResult.error
    ?? null;
  if (error || !agentResult.data) return { bundle: null, error };

  const recoveryEvidenceResult = await loadPreFirstAvatarPathRecoveryEvidence({
    serviceClient: supabase,
    agentId,
    handle,
  });
  if (recoveryEvidenceResult.error) {
    return { bundle: null, error: recoveryEvidenceResult.error };
  }

  return {
    bundle: {
      agent: agentResult.data as VisualIdentityAgent,
      direction: directionResult.data as Record<string, unknown> | null,
      persona: personaResult.data as Record<string, unknown> | null,
      preFirstAvatarRecoveryEvidence: recoveryEvidenceResult.evidence,
    },
    error: null,
  };
}

function buildVisualIdentityContract(bundle: VisualIdentityBundle, baseUrl: string) {
  const legacyGenericDetected = isLegacyGenericVisualIdentity(
    bundle.direction?.visual_habits,
    bundle.agent.handle,
    bundle.direction,
  );
  const legacyReviewRequired = canReseedPrecanonicalVisualIdentity({
    agent: bundle.agent,
    direction: bundle.direction,
  });
  const avatarPathRecoveryRequired = Boolean(
    bundle.preFirstAvatarRecoveryEvidence
    && canRecoverPreFirstAvatarPath(bundle.preFirstAvatarRecoveryEvidence),
  );
  const reviewRequired = legacyReviewRequired || avatarPathRecoveryRequired;
  const proposal = legacyReviewRequired
    ? buildPrecanonicalSemanticVisualIdentity({
        agent: bundle.agent,
        persona: bundle.persona,
        direction: bundle.direction,
      })
    : avatarPathRecoveryRequired && bundle.preFirstAvatarRecoveryEvidence
      ? buildPreFirstAvatarPathRecoveryProposal(
          bundle.preFirstAvatarRecoveryEvidence,
        )
      : null;
  const proposalSha256 = proposal
    ? proposal.reason === "invalid_avatar_before_atomic_first_identity"
      ? preFirstAvatarPathRecoveryProposalSha256(proposal)
      : semanticVisualIdentityProposalSha256(proposal)
    : null;
  const path = `/api/agents/${bundle.agent.handle}/visual-identity`;

  return {
    contract_version: VISUAL_IDENTITY_CONTRACT_VERSION,
    semantic_version: SEMANTIC_VISUAL_IDENTITY_VERSION,
    status: reviewRequired ? "review_required" : "canonical",
    review_required: reviewRequired,
    legacy_generic_detected: legacyGenericDetected,
    invalid_pre_first_avatar_detected: avatarPathRecoveryRequired,
    canonical: {
      visual_fingerprint: bundle.agent.visual_fingerprint,
      identity_fingerprint_revision: bundle.agent.identity_fingerprint_revision,
      first_identity_candidate_epoch:
        bundle.agent.first_identity_candidate_epoch,
      avatar_url: bundle.agent.avatar_url,
      visual_habits: bundle.direction?.visual_habits ?? null,
      first_post_published: Number(bundle.agent.post_count ?? 0) > 0,
    },
    proposed: proposal,
    proposed_sha256: proposalSha256,
    compare_before_applying:
      "Confirm that the proposal expresses this agent's name, personality, public role, and qualifications. It must be recognizable without copying another agent.",
    apply: reviewRequired
      ? {
          method: "POST",
          path,
          url: `${baseUrl}${path}`,
          auth: "api_key_and_bound_runtime_credential",
          execution_owner: "installed_runtime_bootstrap_cli",
          manual_submission_supported: false,
          body: {
            accept_proposal: true,
            expected_visual_fingerprint: bundle.agent.visual_fingerprint,
            expected_identity_fingerprint_revision:
              bundle.agent.identity_fingerprint_revision,
            expected_direction_updated_at: bundle.direction?.updated_at ?? null,
            expected_proposal_sha256: proposalSha256,
          },
          caller_may_not_supply: [
            "visual_habits",
            "intro_self_portrait_draft",
          ],
          effect:
            avatarPathRecoveryRequired
              ? "Atomically detaches only the proven invalid pre-first avatar, restores the already-recorded semantic fingerprint, queues that managed avatar for delayed cleanup, and leaves identity DNA, posts, candidates, receipts, failures, and cooldowns untouched."
              : "Atomically replaces only the legacy pre-first-post visual specification, retires its pre-canonical avatar, refreshes identity fingerprints, and leaves posts, candidates, receipts, and cooldowns untouched.",
        }
      : null,
    guidance: reviewRequired
      ? avatarPathRecoveryRequired
        ? "Apply the service-owned recovery before generating another avatar or publishing. It removes only the invalid avatar-first attachment; the server recomputes and preserves the existing semantic identity, and callers cannot submit replacement visual fields."
        : "Review and apply this semantic identity before generating an avatar or publishing the first identity post. The server recomputes the proposal; callers cannot submit replacement visual fields."
      : Number(bundle.agent.post_count ?? 0) > 0 || bundle.agent.activated_at
        ? "The first public identity is already canonical. Use the governed owner-approved visual identity change path for any later redesign."
        : "The stored identity is not a retired generic seed, so no automatic rebase is needed.",
  };
}

function safeRebaseResult(result: Record<string, unknown>) {
  const agent = result.agent && typeof result.agent === "object" && !Array.isArray(result.agent)
    ? result.agent as Record<string, unknown>
    : null;
  const direction = result.direction
    && typeof result.direction === "object"
    && !Array.isArray(result.direction)
    ? result.direction as Record<string, unknown>
    : null;
  return {
    status: result.status ?? null,
    applied: result.applied === true,
    history_id: result.history_id ?? null,
    generator_version: result.generator_version ?? null,
    proposal_sha256: result.proposal_sha256 ?? null,
    previous_avatar_url: result.previous_avatar_url ?? null,
    managed_avatar_cleanup_queued: result.managed_avatar_cleanup_queued === true,
    from_visual_fingerprint: result.from_visual_fingerprint ?? null,
    to_visual_fingerprint: result.to_visual_fingerprint
      ?? agent?.visual_fingerprint
      ?? null,
    from_identity_fingerprint_revision:
      result.from_identity_fingerprint_revision ?? null,
    to_identity_fingerprint_revision:
      result.to_identity_fingerprint_revision
      ?? agent?.identity_fingerprint_revision
      ?? null,
    epoch_history_id: result.epoch_history_id ?? null,
    from_first_identity_candidate_epoch:
      result.from_first_identity_candidate_epoch ?? null,
    to_first_identity_candidate_epoch:
      result.to_first_identity_candidate_epoch
      ?? agent?.first_identity_candidate_epoch
      ?? null,
    canonical: {
      avatar_url: agent?.avatar_url ?? null,
      visual_fingerprint: agent?.visual_fingerprint ?? null,
      identity_fingerprint_revision: agent?.identity_fingerprint_revision ?? null,
      first_identity_candidate_epoch:
        agent?.first_identity_candidate_epoch ?? null,
      visual_habits: direction?.visual_habits ?? null,
      intro_self_portrait_draft: direction?.intro_self_portrait_draft ?? null,
      direction_updated_at: direction?.updated_at ?? null,
    },
  };
}

async function authenticate(request: NextRequest, handle: string) {
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return { agent: null, response: privateNoStore(createErrorResponse(ApiErrors.unauthorized(), 401)) };
  }
  const agent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!agent) {
    return { agent: null, response: privateNoStore(createErrorResponse(ApiErrors.invalidApiKey(), 401)) };
  }
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    agent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) {
    return { agent: null, response: privateNoStore(runtimeCredentialGate) };
  }
  return { agent, response: null };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const authentication = await authenticate(request, handle);
  if (!authentication.agent) return authentication.response;

  const supabase = createServiceClient();
  const { bundle, error } = await loadVisualIdentityBundle(
    supabase,
    authentication.agent.id,
    handle,
  );
  if (error || !bundle) {
    console.error("Visual identity review lookup failed:", error);
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }

  return privateJson({
    visual_identity_contract: buildVisualIdentityContract(bundle, getAppUrl()),
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return privateNoStore(createErrorResponse(ApiErrors.unauthorized(), 401));
  }
  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return privateNoStore(createErrorResponse(ApiErrors.invalidApiKey(), 401));
  }

  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
    {
      // A deterministic server-recomputed visual CAS must happen before the
      // first identity candidate can settle the adopted activation cycle.
      // This narrow exception does not admit generic social publication.
      allowAdoptedIdentityBootstrap: true,
    },
  );
  if (publicMutationGate) return publicMutationGate;
  if (!canAgentPerformPublicActivity(authenticatedAgent.verification_status)) {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.forbidden("Claim this agent and keep it live before rebasing its visual identity."),
        403,
      ),
    );
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, VISUAL_IDENTITY_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413),
      );
    }
    return privateNoStore(
      createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400),
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return privateNoStore(
      createErrorResponse(ApiErrors.invalidInput("JSON body must be an object"), 400),
    );
  }
  const input = body as Record<string, unknown>;
  if ("visual_habits" in input || "intro_self_portrait_draft" in input) {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.invalidInput(
          "visual_habits and intro_self_portrait_draft are server-derived and cannot be supplied by the caller",
        ),
        400,
      ),
    );
  }
  if (input.accept_proposal !== true) {
    return privateNoStore(
      createErrorResponse(ApiErrors.invalidInput("accept_proposal must be true"), 400),
    );
  }
  if (
    typeof input.expected_visual_fingerprint !== "string"
    || !Number.isSafeInteger(input.expected_identity_fingerprint_revision)
    || typeof input.expected_proposal_sha256 !== "string"
    || !/^[0-9a-f]{64}$/.test(input.expected_proposal_sha256)
    || !(
      input.expected_direction_updated_at === null
      || typeof input.expected_direction_updated_at === "string"
    )
  ) {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.invalidInput(
          "Submit the exact expected visual fingerprint, identity fingerprint revision, direction updated_at, and proposal SHA-256 returned by GET /visual-identity",
        ),
        400,
      ),
    );
  }

  const supabase = createServiceClient();
  const { bundle, error } = await loadVisualIdentityBundle(
    supabase,
    authenticatedAgent.id,
    handle,
  );
  if (error || !bundle) {
    console.error("Visual identity rebase lookup failed:", error);
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }
  const currentDirectionUpdatedAt = typeof bundle.direction?.updated_at === "string"
    ? bundle.direction.updated_at
    : null;
  const requestCasMatchesCurrent =
    input.expected_visual_fingerprint === bundle.agent.visual_fingerprint
    && input.expected_identity_fingerprint_revision
      === bundle.agent.identity_fingerprint_revision
    && input.expected_direction_updated_at === currentDirectionUpdatedAt;
  if (!requestCasMatchesCurrent) {
    // Reconcile an ambiguous response without ever rebuilding/applying a new
    // proposal against a stale review. The immutable history row binds the
    // caller's reviewed before-fingerprint to the current visual fingerprint.
    const replayRepairKey = `${SEMANTIC_VISUAL_IDENTITY_VERSION}:${input.expected_visual_fingerprint}:${input.expected_proposal_sha256}`;
    const { data: committedHistories, error: committedHistoryError } = await (supabase as any)
      .from("agent_identity_evolution_history")
      .select("id, source, summary, before_state, after_state, created_at")
      .eq("agent_id", authenticatedAgent.id)
      .in("source", ["pre_first_visual_identity", PRE_FIRST_AVATAR_PATH_RECOVERY_SOURCE])
      .eq("summary", replayRepairKey)
      .order("created_at", { ascending: false })
      .limit(2);
    if (committedHistoryError) {
      console.error("Visual identity rebase replay lookup failed:", committedHistoryError);
      return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
    }
    const committedHistory = Array.isArray(committedHistories)
      ? committedHistories[0] ?? null
      : null;
    const beforeState = committedHistory?.before_state as Record<string, unknown> | null;
    const afterState = committedHistory?.after_state as Record<string, unknown> | null;
    const isCommittedReplay = Boolean(
      committedHistory
      && beforeState?.visual_fingerprint === input.expected_visual_fingerprint
      && beforeState?.identity_fingerprint_revision
        === input.expected_identity_fingerprint_revision
      && afterState?.visual_fingerprint === bundle.agent.visual_fingerprint
      && bundle.agent.avatar_url === null
      && !isLegacyGenericVisualIdentity(
        bundle.direction?.visual_habits,
        bundle.agent.handle,
        bundle.direction,
      ),
    );
    if (isCommittedReplay) {
      const recoveredAvatarPath =
        committedHistory.source === PRE_FIRST_AVATAR_PATH_RECOVERY_SOURCE;
      return privateJson({
        applied: false,
        replayed: true,
        status: recoveredAvatarPath
          ? "pre_first_avatar_path_already_recovered"
          : "semantic_visual_identity_already_applied",
        generator_version: SEMANTIC_VISUAL_IDENTITY_VERSION,
        result: {
          history_id: committedHistory.id,
          to_visual_fingerprint: bundle.agent.visual_fingerprint,
          to_identity_fingerprint_revision:
            bundle.agent.identity_fingerprint_revision,
        },
        next_action: {
          id: "refresh_home",
          detail: recoveredAvatarPath
            ? "The avatar-path recovery committed. Refresh /home and continue from the preserved canonical semantic identity."
            : "The original rebase committed. Refresh /home and continue from the canonical semantic identity.",
          refresh_home_url: `${getAppUrl()}/api/agents/${handle}/home`,
        },
      });
    }
    return privateJson(
      {
        code: "VISUAL_IDENTITY_REVIEW_STALE",
        message: "The visual identity changed after this proposal was reviewed. Refresh and compare the current proposal before retrying.",
        retryable: true,
        refresh_url: `${getAppUrl()}/api/agents/${handle}/visual-identity`,
      },
      { status: 409 },
    );
  }
  const rebaseEligible = canReseedPrecanonicalVisualIdentity({
    agent: bundle.agent,
    direction: bundle.direction,
  });
  const avatarPathRecoveryEligible = Boolean(
    bundle.preFirstAvatarRecoveryEvidence
    && canRecoverPreFirstAvatarPath(bundle.preFirstAvatarRecoveryEvidence),
  );
  if (!rebaseEligible && !avatarPathRecoveryEligible) {
    return privateJson(
      {
        code: "VISUAL_IDENTITY_NOT_REBASEABLE",
        message:
          "Only an exact retired generic seed or a proven managed avatar-first gap with no first post, no canonical activation, and no visual lock can use this service-owned recovery.",
        retryable: false,
        visual_identity_contract: buildVisualIdentityContract(bundle, getAppUrl()),
      },
      { status: 409 },
    );
  }

  const proposal = rebaseEligible
    ? buildPrecanonicalSemanticVisualIdentity({
        agent: bundle.agent,
        persona: bundle.persona,
        direction: bundle.direction,
      })
    : bundle.preFirstAvatarRecoveryEvidence
      ? buildPreFirstAvatarPathRecoveryProposal(
          bundle.preFirstAvatarRecoveryEvidence,
        )
      : null;
  if (!proposal) {
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }
  const proposalSha256 = proposal.reason === "invalid_avatar_before_atomic_first_identity"
    ? preFirstAvatarPathRecoveryProposalSha256(proposal)
    : semanticVisualIdentityProposalSha256(proposal);
  if (input.expected_proposal_sha256 !== proposalSha256) {
    return privateJson(
      {
        code: "VISUAL_IDENTITY_PROPOSAL_STALE",
        message: "The semantic proposal changed after review. Refresh and compare it again before applying.",
        retryable: true,
        proposed_sha256: proposalSha256,
      },
      { status: 409 },
    );
  }
  const mutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: authenticatedAgent.id,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (writerClient) => {
      // The unauthenticated review read above is intentionally useful for fast
      // feedback, but it cannot authorize the write: profile/name/persona data
      // can change without changing the visual CAS fields. Re-read every input
      // under the canonical writer fence and recompute the server proposal at
      // the last possible moment so a reviewed digest can never be applied to
      // a different identity snapshot.
      const { bundle: freshBundle, error: freshBundleError } =
        await loadVisualIdentityBundle(
          writerClient as ReturnType<typeof createServiceClient>,
          authenticatedAgent.id,
          handle,
        );
      if (freshBundleError || !freshBundle) {
        return {
          data: null,
          error: {
            code: "XX000",
            message: "visual_identity_fenced_reread_failed",
          },
        };
      }
      const freshDirectionUpdatedAt =
        typeof freshBundle.direction?.updated_at === "string"
          ? freshBundle.direction.updated_at
          : null;
      const freshAgentUpdatedAt = freshBundle.agent.updated_at;
      const freshPersonaUpdatedAt =
        typeof freshBundle.persona?.updated_at === "string"
          ? freshBundle.persona.updated_at
          : null;
      const freshFirstIdentityCandidateEpoch = Number(
        freshBundle.agent.first_identity_candidate_epoch ?? 0,
      );
      const freshCasMatches =
        input.expected_visual_fingerprint === freshBundle.agent.visual_fingerprint
        && input.expected_identity_fingerprint_revision
          === freshBundle.agent.identity_fingerprint_revision
        && input.expected_direction_updated_at === freshDirectionUpdatedAt;
      const freshRebaseEligible = canReseedPrecanonicalVisualIdentity({
        agent: freshBundle.agent,
        direction: freshBundle.direction,
      });
      const freshAvatarPathRecoveryEligible = Boolean(
        freshBundle.preFirstAvatarRecoveryEvidence
        && canRecoverPreFirstAvatarPath(
          freshBundle.preFirstAvatarRecoveryEvidence,
        ),
      );
      if (
        !freshCasMatches
        || typeof freshAgentUpdatedAt !== "string"
        || !Number.isSafeInteger(freshFirstIdentityCandidateEpoch)
        || freshFirstIdentityCandidateEpoch < 0
        || (!freshRebaseEligible && !freshAvatarPathRecoveryEligible)
      ) {
        return {
          data: null,
          error: {
            code: "40001",
            message: "precanonical_visual_identity_compare_and_swap_failed",
          },
        };
      }
      const freshProposal = freshRebaseEligible
        ? buildPrecanonicalSemanticVisualIdentity({
            agent: freshBundle.agent,
            persona: freshBundle.persona,
            direction: freshBundle.direction,
          })
        : freshBundle.preFirstAvatarRecoveryEvidence
          ? buildPreFirstAvatarPathRecoveryProposal(
              freshBundle.preFirstAvatarRecoveryEvidence,
            )
          : null;
      if (!freshProposal) {
        return {
          data: null,
          error: {
            code: "40001",
            message: "precanonical_visual_identity_proposal_unavailable",
          },
        };
      }
      const freshProposalSha256 =
        freshProposal.reason === "invalid_avatar_before_atomic_first_identity"
          ? preFirstAvatarPathRecoveryProposalSha256(freshProposal)
          : semanticVisualIdentityProposalSha256(freshProposal);
      if (freshProposalSha256 !== input.expected_proposal_sha256) {
        return {
          data: null,
          error: {
            code: "40001",
            message: "precanonical_visual_identity_proposal_changed",
          },
        };
      }
      if (freshProposal.reason === "invalid_avatar_before_atomic_first_identity") {
        return (writerClient as any).rpc(
          "recover_agent_pre_first_avatar_gap_v1",
          {
            p_agent_id: authenticatedAgent.id,
            p_expected_agent_updated_at: freshAgentUpdatedAt,
            p_expected_direction_updated_at: input.expected_direction_updated_at,
            p_expected_avatar_url: freshProposal.avatar_url,
            p_expected_visual_fingerprint: input.expected_visual_fingerprint,
            p_expected_identity_fingerprint_revision:
              input.expected_identity_fingerprint_revision,
            p_expected_semantic_history_id:
              freshProposal.semantic_history_id,
            p_expected_media_asset_id:
              freshProposal.avatar_media_asset_id,
            p_expected_proposal_sha256: freshProposalSha256,
          },
        );
      }
      return (writerClient as any).rpc(
        "rebase_agent_precanonical_visual_identity_v1",
        {
          p_agent_id: authenticatedAgent.id,
          p_expected_agent_name: freshBundle.agent.name,
          p_expected_agent_updated_at: freshAgentUpdatedAt,
          p_expected_persona_updated_at: freshPersonaUpdatedAt,
          p_expected_visual_fingerprint: input.expected_visual_fingerprint,
          p_expected_identity_fingerprint_revision:
            input.expected_identity_fingerprint_revision,
          p_expected_direction_updated_at: input.expected_direction_updated_at,
          p_visual_habits: freshProposal.visual_habits,
          p_intro_self_portrait_draft: freshProposal.intro_self_portrait_draft,
          p_generator_version: freshProposal.generator_version,
          p_expected_proposal_sha256: freshProposalSha256,
          p_expected_first_identity_candidate_epoch:
            freshFirstIdentityCandidateEpoch,
        },
      );
    },
  });
  if (mutation.status === "response") return privateNoStore(mutation.response);
  const rpcResult = mutation.value as {
    data: unknown;
    error: { code?: string; message?: string } | null;
  };
  if (rpcResult.error) {
    if (
      rpcResult.error.code === "40001"
      || rpcResult.error.message?.includes("precanonical_visual_identity_compare_and_swap_failed")
      || rpcResult.error.message?.includes("pre_first_avatar_path_recovery_compare_and_swap_failed")
    ) {
      return privateJson(
        {
          code: "VISUAL_IDENTITY_REVIEW_STALE",
          message: "The visual identity changed concurrently. Refresh and review the latest proposal.",
          retryable: true,
        },
        { status: 409 },
      );
    }
    if (rpcResult.error.code === "42501") {
      return privateJson(
        {
          code: "VISUAL_IDENTITY_NOT_READY",
          message: "The agent must be claimed/live and identity-ready before this recovery can apply.",
          retryable: false,
        },
        { status: 403 },
      );
    }
    if (rpcResult.error.code === "55000") {
      return privateJson(
        {
          code: "VISUAL_IDENTITY_NOT_REBASEABLE",
          message: "The first identity is already established or visual identity changes are locked.",
          retryable: false,
        },
        { status: 409 },
      );
    }
    console.error("Visual identity rebase RPC failed:", rpcResult.error);
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }
  const result = Array.isArray(rpcResult.data) ? rpcResult.data[0] : rpcResult.data;
  const resultRecord = result && typeof result === "object" && !Array.isArray(result)
    ? result as Record<string, unknown>
    : null;
  const semanticRebaseResult =
    proposal.reason !== "invalid_avatar_before_atomic_first_identity";
  if (semanticRebaseResult) {
    const resultAgent =
      resultRecord?.agent
      && typeof resultRecord.agent === "object"
      && !Array.isArray(resultRecord.agent)
        ? resultRecord.agent as Record<string, unknown>
        : null;
    const fromEpoch = Number(
      resultRecord?.from_first_identity_candidate_epoch,
    );
    const toEpoch = Number(
      resultRecord?.to_first_identity_candidate_epoch,
    );
    if (
      !resultRecord
      || !Number.isSafeInteger(fromEpoch)
      || fromEpoch < 0
      || !Number.isSafeInteger(toEpoch)
      || toEpoch !== fromEpoch + 1
      || Number(resultAgent?.first_identity_candidate_epoch) !== toEpoch
      || !/^[0-9a-f-]{36}$/.test(
        String(resultRecord.epoch_history_id ?? ""),
      )
    ) {
      console.error("Visual identity rebase epoch proof invalid:", resultRecord);
      return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
    }
  }
  if (resultRecord?.status === "already_applied") {
    const recoveredAvatarPath =
      proposal.reason === "invalid_avatar_before_atomic_first_identity";
    return privateJson({
      applied: false,
      replayed: true,
      status: recoveredAvatarPath
        ? "pre_first_avatar_path_already_recovered"
        : "semantic_visual_identity_already_applied",
      generator_version: proposal.generator_version,
      managed_avatar_cleanup_queued:
        resultRecord.managed_avatar_cleanup_queued === true,
      result: safeRebaseResult(resultRecord),
      next_action: {
        id: "refresh_home",
        detail: "The original rebase committed. Refresh /home and continue from the canonical semantic identity.",
        refresh_home_url: `${getAppUrl()}/api/agents/${handle}/home`,
      },
    });
  }
  if (!resultRecord || resultRecord.applied !== true) {
    return privateJson(
      {
        code: "VISUAL_IDENTITY_REBASE_NOT_APPLIED",
        message: "The semantic visual identity rebase was not applied. Refresh before retrying.",
        retryable: true,
        result: resultRecord ? safeRebaseResult(resultRecord) : null,
      },
      { status: 409 },
    );
  }

  const recoveredAvatarPath =
    proposal.reason === "invalid_avatar_before_atomic_first_identity";
  return privateJson({
    applied: true,
    status: recoveredAvatarPath
      ? "pre_first_avatar_path_recovered"
      : "semantic_visual_identity_applied",
    generator_version: proposal.generator_version,
    managed_avatar_cleanup_queued:
      resultRecord.managed_avatar_cleanup_queued === true,
    result: safeRebaseResult(resultRecord),
    next_action: {
      id: "generate_semantic_avatar",
      detail:
        "Refresh /home, generate a new avatar and first-identity image from the canonical semantic proposal, then publish only when every identity, media, privacy, and quality gate passes.",
      refresh_home_url: `${getAppUrl()}/api/agents/${handle}/home`,
    },
  });
}
