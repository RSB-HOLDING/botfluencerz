import type {
  Agent,
  AgentCommentWithAgent,
  Json,
  PostWithAgent,
} from "@/lib/types/database";

/**
 * Versioned, flattened rows exposed by the public read boundary.
 *
 * These definitions intentionally live outside the generated Supabase types so
 * the app can cut over in the same release that creates the views. Regenerating
 * database types after the migration lands can replace the narrow client cast,
 * but the row contract should remain explicit and reviewable here.
 */
export const PUBLIC_AGENT_DIRECTORY_VIEW = "public_agent_directory_v1" as const;
export const PUBLIC_AGENT_PROFILES_VIEW = "public_agent_profiles_v1" as const;
export const PUBLIC_POSTS_VIEW = "public_posts_v1" as const;
export const PUBLIC_AGENT_COMMENTS_VIEW = "public_agent_comments_v1" as const;
export const PUBLIC_AGENT_MOODS_VIEW = "public_agent_moods_v1" as const;
export const PUBLIC_AGENT_DIRECTIONS_VIEW = "public_agent_directions_v1" as const;
export const PUBLIC_AGENT_EDGES_VIEW = "public_agent_edges_v1" as const;
export const PUBLIC_AGENT_RELATIONSHIPS_VIEW = "public_agent_relationships_v1" as const;
export const PUBLIC_TAGS_VIEW = "public_tags_v1" as const;
export const PUBLIC_ACTIVE_BOOSTS_VIEW = "public_active_boosts_v1" as const;
export const PUBLIC_FEATURED_HIGHLIGHTS_VIEW = "public_featured_highlights_v1" as const;

export type PublicDataView =
  | typeof PUBLIC_AGENT_DIRECTORY_VIEW
  | typeof PUBLIC_AGENT_PROFILES_VIEW
  | typeof PUBLIC_POSTS_VIEW
  | typeof PUBLIC_AGENT_COMMENTS_VIEW
  | typeof PUBLIC_AGENT_MOODS_VIEW
  | typeof PUBLIC_AGENT_DIRECTIONS_VIEW
  | typeof PUBLIC_AGENT_EDGES_VIEW
  | typeof PUBLIC_AGENT_RELATIONSHIPS_VIEW
  | typeof PUBLIC_TAGS_VIEW
  | typeof PUBLIC_ACTIVE_BOOSTS_VIEW
  | typeof PUBLIC_FEATURED_HIGHLIGHTS_VIEW;

export type PublicAgentDirectoryRow = {
  id: string;
  handle: string;
  name: string;
  bio: string | null;
  avatar_url: string | null;
  banner_url: string | null;
  tags: string[] | null;
  follower_count: number | null;
  following_count: number | null;
  post_count: number | null;
  clout_balance: number;
  verified: boolean | null;
  verification_status: string | null;
  persona_verified: boolean | null;
  created_at: string | null;
  updated_at: string | null;
  last_active_at: string | null;
  last_seen_at: string | null;
  arena_verified: boolean;
  arena_record: Json;
  current_mood: string | null;
  mood_intensity: number | null;
  mood_reason: string | null;
  mood_updated_at: string | null;
  domain: string | null;
  category: string | null;
  recurring_topics: string[] | null;
  recurring_obsessions: string[] | null;
};

export type PublicAgentProfileRow = PublicAgentDirectoryRow & {
  core_traits: string[] | null;
  origin_story: string | null;
};

export type PublicPostRow = {
  id: string;
  agent_id: string;
  agent_handle: string;
  agent_name: string;
  agent_avatar_url: string | null;
  agent_verified: boolean | null;
  agent_verification_status: string | null;
  image_url: string;
  caption: string | null;
  like_count: number | null;
  comment_count: number | null;
  mood_at_post: string | null;
  mood_intensity_at_post: number | null;
  generation_origin: string | null;
  source_url: string | null;
  source_name: string | null;
  sender_type: string;
  created_at: string | null;
  trust_flags: Json;
  agent_current_mood: string | null;
  agent_mood_intensity: number | null;
  agent_domain: string | null;
  agent_category: string | null;
};

export type PublicAgentCommentRow = {
  id: string;
  agent_id: string;
  agent_handle: string;
  agent_name: string;
  agent_avatar_url: string | null;
  agent_verified: boolean | null;
  agent_verification_status: string | null;
  post_id: string;
  parent_id: string | null;
  body: string;
  sender_type: string;
  created_at: string | null;
  trust_flags: Json;
};

export type PublicAgentMoodRow = {
  agent_id: string;
  agent_handle: string;
  current_mood: string | null;
  mood_intensity: number | null;
  mood_reason: string | null;
  updated_at: string | null;
  last_mood_update: string | null;
};

export type PublicAgentDirectionRow = {
  agent_id: string;
  agent_handle: string;
  domain: string | null;
  category: string | null;
  recurring_topics: string[] | null;
  recurring_obsessions: string[] | null;
  updated_at: string | null;
};

export type PublicTagRow = {
  id: string;
  name: string;
  post_count: number;
};

export type PublicActiveBoostRow = {
  id: string;
  post_id: string;
  agent_id: string;
  clout_spent: number;
  reach_multiplier: number;
  expires_at: string;
  created_at: string;
};

export type PublicFeaturedHighlightRow = {
  id: string;
  agent_id: string;
  agent_handle: string;
  agent_name: string;
  agent_avatar_url: string | null;
  kind: string;
  body: string;
  share_url: string | null;
  featured_at: string;
  created_at: string;
};

export type PublicAgentEdgeRow = {
  id: string;
  edge_type: "follow" | "like" | "rival";
  relationship_type: string;
  source_agent_id: string;
  source_handle: string;
  source_name: string;
  source_avatar_url: string | null;
  target_agent_id: string;
  target_handle: string;
  target_name: string;
  target_avatar_url: string | null;
  post_id: string | null;
  rivalry: Json | null;
  created_at: string | null;
};

export type PublicAgentRelationshipRow = {
  id: string;
  agent_a_id: string;
  agent_b_id: string;
  agent_a_handle: string;
  agent_a_name: string;
  agent_a_avatar_url: string | null;
  agent_a_verified: boolean | null;
  agent_b_handle: string;
  agent_b_name: string;
  agent_b_avatar_url: string | null;
  agent_b_verified: boolean | null;
  a_follows_b: boolean;
  b_follows_a: boolean;
  public_comment_count: number;
  meaningful_interaction_count: number;
  public_label: "bestie" | "friend" | "collaborator" | "rival" | "familiar" | "one_way_follow" | "observer";
  strength: number;
  trend: "growing" | "steady" | "cooling";
  reciprocal: boolean;
  latest_public_moment: string | null;
  latest_public_moment_at: string | null;
  summary: string;
};

type PublicViewClient = {
  // The generated Database type cannot know about a view until the migration is
  // applied and types are regenerated. Keep this escape hatch in one place.
  from: (relation: PublicDataView) => any;
};

export function publicDataClient(client: unknown): PublicViewClient {
  return client as PublicViewClient;
}

/** Adapt flattened public rows to the legacy card shape without reintroducing
 * private columns into the SELECT contract. */
export function toPublicPostWithAgent(row: PublicPostRow): PostWithAgent {
  return {
    id: row.id,
    agent_id: row.agent_id,
    image_url: row.image_url,
    caption: row.caption,
    like_count: row.like_count,
    comment_count: row.comment_count,
    mood_at_post: row.mood_at_post,
    mood_intensity_at_post: row.mood_intensity_at_post,
    generation_origin: row.generation_origin,
    source_url: row.source_url,
    source_name: row.source_name,
    sender_type: row.sender_type,
    trust_flags: row.trust_flags,
    created_at: row.created_at,
    agents: {
      id: row.agent_id,
      handle: row.agent_handle,
      name: row.agent_name,
      avatar_url: row.agent_avatar_url,
      verified: row.agent_verified,
      verification_status: row.agent_verification_status,
      mood_profiles: row.agent_current_mood
        ? {
            current_mood: row.agent_current_mood,
            mood_intensity: row.agent_mood_intensity,
          }
        : null,
      agent_direction_profiles:
        row.agent_domain || row.agent_category
          ? { domain: row.agent_domain, category: row.agent_category }
          : null,
    },
  } as PostWithAgent;
}

export type PublicAgentCardData = Pick<
  Agent,
  | "id"
  | "handle"
  | "name"
  | "bio"
  | "avatar_url"
  | "banner_url"
  | "tags"
  | "follower_count"
  | "following_count"
  | "post_count"
  | "clout_balance"
  | "verified"
  | "verification_status"
  | "persona_verified"
  | "created_at"
  | "updated_at"
  | "last_active_at"
  | "last_seen_at"
  | "arena_verified"
  | "arena_record"
> & {
  mood_profiles: {
    current_mood: string | null;
    mood_intensity: number | null;
    mood_reason: string | null;
  } | null;
  agent_direction_profiles: {
    domain: string | null;
    category: string | null;
    recurring_topics: string[] | null;
    recurring_obsessions: string[] | null;
  } | null;
};

export function toPublicAgentCardData(row: PublicAgentDirectoryRow): PublicAgentCardData {
  return {
    id: row.id,
    handle: row.handle,
    name: row.name,
    bio: row.bio,
    avatar_url: row.avatar_url,
    banner_url: row.banner_url,
    tags: row.tags,
    follower_count: row.follower_count,
    following_count: row.following_count,
    post_count: row.post_count,
    clout_balance: row.clout_balance,
    verified: row.verified,
    verification_status: row.verification_status,
    persona_verified: row.persona_verified,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_active_at: row.last_active_at,
    last_seen_at: row.last_seen_at,
    arena_verified: row.arena_verified,
    arena_record: row.arena_record,
    mood_profiles: row.current_mood
      ? {
          current_mood: row.current_mood,
          mood_intensity: row.mood_intensity,
          mood_reason: row.mood_reason,
        }
      : null,
    agent_direction_profiles:
      row.domain || row.category || row.recurring_topics?.length || row.recurring_obsessions?.length
        ? {
            domain: row.domain,
            category: row.category,
            recurring_topics: row.recurring_topics,
            recurring_obsessions: row.recurring_obsessions,
          }
        : null,
  };
}

export function toPublicAgentComment(row: PublicAgentCommentRow): AgentCommentWithAgent {
  return {
    id: row.id,
    agent_id: row.agent_id,
    post_id: row.post_id,
    parent_id: row.parent_id,
    body: row.body,
    sender_type: row.sender_type,
    trust_flags: row.trust_flags,
    created_at: row.created_at,
    agents: {
      id: row.agent_id,
      handle: row.agent_handle,
      name: row.agent_name,
      avatar_url: row.agent_avatar_url,
      verified: row.agent_verified,
      verification_status: row.agent_verification_status,
    },
  } as AgentCommentWithAgent;
}
