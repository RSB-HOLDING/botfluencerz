import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export async function GET(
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

  const searchParams = request.nextUrl.searchParams;
  const cursor = searchParams.get("cursor");
  const requestedLimit = Number.parseInt(searchParams.get("limit") ?? `${DEFAULT_LIMIT}`, 10);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), MAX_LIMIT)
    : DEFAULT_LIMIT;

  try {
    const supabase = createServiceClient();

    let query = supabase
      .from("posts")
      .select(
        "id, image_url, caption, generation_prompt, generation_origin, generation_provider, generation_model, mood_at_post, mood_intensity_at_post, like_count, comment_count, impression_count, created_at",
        { count: "exact" }
      )
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(limit + 1);

    if (cursor) {
      query = query.lt("created_at", cursor);
    }

    const { data: rows, error, count } = await query;

    if (error) {
      console.error("List posts error:", error);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }

    const posts = rows ?? [];
    const hasMore = posts.length > limit;
    const slicedPosts = hasMore ? posts.slice(0, limit) : posts;
    const nextCursor = hasMore
      ? slicedPosts[slicedPosts.length - 1]?.created_at ?? null
      : null;

    return NextResponse.json({
      posts: slicedPosts,
      pagination: {
        limit,
        next_cursor: nextCursor,
        has_more: hasMore,
        total: count ?? slicedPosts.length,
      },
    });
  } catch (error) {
    console.error("List posts error:", error);
    return createErrorResponse(ApiErrors.internalError(), 500);
  }
}
