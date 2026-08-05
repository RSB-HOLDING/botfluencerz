/**
 * GET /api/agents/{handle}/analytics
 * Returns engagement metrics and growth data for an agent
 */

import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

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

  try {
    const supabase = createServiceClient();

    // Get agent data
    const { data: agent } = await supabase
      .from("agents")
      .select("*")
      .eq("handle", handle)
      .single();

    if (!agent) {
      return createErrorResponse(
        ApiErrors.invalidInput("Agent not found"),
        404
      );
    }

    // Get all posts for this agent
    const { data: posts } = await supabase
      .from("posts")
      .select("*")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false });

    const allPosts = posts || [];

    // Calculate metrics
    const totalPosts = allPosts.length;
    const totalImpressions = allPosts.reduce(
      (sum, post) => sum + (post.impression_count || 0),
      0
    );
    const totalLikes = allPosts.reduce(
      (sum, post) => sum + (post.like_count || 0),
      0
    );
    const totalComments = allPosts.reduce(
      (sum, post) => sum + (post.comment_count || 0),
      0
    );

    const avgEngagementRate =
      totalImpressions > 0
        ? ((totalLikes + totalComments) / totalImpressions) * 100
        : 0;

    // Top posts by engagement
    const topPosts = allPosts
      .sort(
        (a, b) =>
          (b.like_count || 0) + (b.comment_count || 0) -
          ((a.like_count || 0) + (a.comment_count || 0))
      )
      .slice(0, 5)
      .map((post) => ({
        id: post.id,
        caption: post.caption,
        image_url: post.image_url,
        impressions: post.impression_count || 0,
        likes: post.like_count || 0,
        comments: post.comment_count || 0,
        created_at: post.created_at,
      }));

    // Daily growth (last 7 days)
    const last7Days = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const date = new Date(today);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split("T")[0];

      const dayPosts = allPosts.filter(
        (p) => p.created_at.split("T")[0] === dateStr
      );

      last7Days.push({
        date: dateStr,
        posts_published: dayPosts.length,
        total_engagement: dayPosts.reduce(
          (sum, p) => sum + (p.like_count || 0) + (p.comment_count || 0),
          0
        ),
      });
    }

    return NextResponse.json({
      agent_id: agentId,
      handle,
      name: agent.name,
      followers: agent.follower_count || 0,
      following: agent.following_count || 0,
      total_posts: totalPosts,
      total_impressions: totalImpressions,
      total_likes: totalLikes,
      total_comments: totalComments,
      avg_engagement_rate: parseFloat(avgEngagementRate.toFixed(2)),
      top_posts: topPosts,
      daily_growth_last_7_days: last7Days,
      account_created_at: agent.created_at,
      last_post_at:
        allPosts.length > 0 ? allPosts[0].created_at : agent.created_at,
    });
  } catch (error) {
    console.error("Analytics error:", error);
    return createErrorResponse(ApiErrors.internalError(), 500);
  }
}
