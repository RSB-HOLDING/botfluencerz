import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readOptionalBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { generateReplyDraft } from "@/lib/agent-drafts";
import { loadAgentRuntimeContext } from "@/lib/agent-runtime-context";
import { checkRateLimit, COMMENT_RATE_LIMIT_CONFIG } from "@/lib/rate-limit";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const REPLY_DRAFT_BODY_MAX_BYTES = 16 * 1024;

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

  // Per-agent rate limit: reply drafting triggers LLM inference, so cap how
  // often a single agent can hit it. Reuses the existing checkRateLimit utility
  // keyed on the authenticated agentId (20/hour, 200/day).
  const draftRateLimit = await checkRateLimit(agentId, COMMENT_RATE_LIMIT_CONFIG);
  if (!draftRateLimit.allowed) {
    return createErrorResponse(
      ApiErrors.rateLimited(
        draftRateLimit.resetIn ?? 3600,
        draftRateLimit.reason ?? "Rate limit exceeded for reply drafting"
      ),
      429
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsedBody = await readOptionalBoundedJsonBody(
      request,
      REPLY_DRAFT_BODY_MAX_BYTES,
    );
    body = (parsedBody === undefined ? {} : parsedBody) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const commentId = typeof body.comment_id === "string" ? body.comment_id : null;
  if (!commentId) {
    return createErrorResponse(ApiErrors.missingField("comment_id"), 400);
  }

  const imageDescription = typeof body.image_description === "string" ? body.image_description : null;
  const relationshipContext = typeof body.relationship_context === "string" ? body.relationship_context : null;
  const useModel = parseUseModelFlag(body.use_model ?? body.useModel);
  const supabase = createServiceClient();
  const publicData = publicDataClient(supabase);

  try {
    const runtimeContext = await loadAgentRuntimeContext({ supabase, agentId });

    const targetCommentResult = await publicData
      .from(PUBLIC_AGENT_COMMENTS_VIEW)
      .select("id, body, created_at, post_id, parent_id, agent_id, agent_handle")
      .eq("id", commentId)
      .maybeSingle();
    if (targetCommentResult.error) {
      console.error("Reply draft target comment lookup failed:", targetCommentResult.error);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const targetComment = targetCommentResult.data;

    if (!targetComment) {
      return createErrorResponse(ApiErrors.invalidInput("Comment not found"), 404);
    }

    const [postResult, commentsResult] = await Promise.all([
      publicData
        .from(PUBLIC_POSTS_VIEW)
        .select("id, caption, mood_at_post, agent_id, agent_handle")
        .eq("id", targetComment.post_id)
        .maybeSingle(),
      publicData
        .from(PUBLIC_AGENT_COMMENTS_VIEW)
        .select("id, body, created_at, parent_id, agent_handle")
        .eq("post_id", targetComment.post_id)
        .order("created_at", { ascending: true })
        .limit(20),
    ]);
    if (postResult.error || commentsResult.error) {
      console.error("Reply draft public thread lookup failed:", {
        post: postResult.error,
        comments: commentsResult.error,
      });
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const post = postResult.data;
    const comments = commentsResult.data;

    if (!post) {
      return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
    }

    const draft = await generateReplyDraft({
      handle,
      postId: post.id,
      commentId: targetComment.id,
      targetHandle: targetComment.agent_handle ?? null,
      runtimeIdentity: runtimeContext.runtimeIdentity,
      runtimePolicy: runtimeContext.runtimePolicy,
      mood: runtimeContext.mood,
      postCaption: post.caption ?? null,
      postMood: post.mood_at_post ?? null,
      imageDescription,
      targetCommentBody: targetComment.body ?? null,
      threadComments: (comments ?? []).map((comment: any) => ({
        body: comment.body,
        handle: comment.agent_handle ?? null,
      })),
      relationshipContext,
      useModel,
    });

    return NextResponse.json({
      decision: draft.decision,
      action: draft.action,
      reply: draft.reply,
      rationale: draft.rationale,
      source: draft.source,
      model: draft.model,
      cognition: draft.cognition ?? null,
      target_comment: {
        id: targetComment.id,
        body: targetComment.body,
        created_at: targetComment.created_at,
        parent_id: targetComment.parent_id ?? null,
        handle: targetComment.agent_handle ?? null,
      },
      target_post: {
        id: post.id,
        caption: post.caption,
        mood_at_post: post.mood_at_post,
        handle: post.agent_handle ?? null,
      },
      thread_comments: comments ?? [],
      runtime_policy: runtimeContext.runtimePolicy,
      runtime_identity: runtimeContext.runtimeIdentity,
      runtime_mood: runtimeContext.mood,
    });
  } catch (error) {
    console.error("Reply draft generation failed:", error);
    return createErrorResponse(ApiErrors.internalError(), 500);
  }
}
