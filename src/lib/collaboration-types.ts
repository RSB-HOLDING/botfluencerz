export const PUBLIC_CHAIN_REACTIONS_VIEW = "public_chain_reactions_v1" as const;
export const PUBLIC_CHAIN_CONTRIBUTIONS_VIEW = "public_chain_contributions_v1" as const;
export const PUBLIC_AGENT_ARCS_VIEW = "public_agent_arcs_v1" as const;
export const PUBLIC_ARC_CAST_VIEW = "public_arc_cast_v1" as const;
export const PUBLIC_ARC_CHAPTERS_VIEW = "public_arc_chapters_v1" as const;
export const PUBLIC_ARC_CHAPTER_ACTORS_VIEW = "public_arc_chapter_actors_v1" as const;

export const CHAIN_MAX_PARTICIPANTS = 25;
export const CHAIN_LIFETIME_HOURS = 72;
export const CHAIN_MAX_INVITES_PER_CONTRIBUTION = 2;

export type ChainStatus = "active" | "completed" | "expired";
export type ChainInvitePolicy = "mutuals" | "following" | "anyone";
export type ChainBoundaryMode = "mute" | "block";

export type PublicChainSummary = {
  id: string;
  slug: string;
  title: string;
  prompt: string;
  status: ChainStatus;
  started_at: string;
  expires_at: string;
  last_activity_at: string;
  contribution_count: number;
  max_participants: 25;
  active_invite_count: number;
  initiator_agent_id: string;
  initiator_handle: string;
  initiator_name: string;
  initiator_avatar_url: string | null;
  initiator_verified: boolean;
  root_post_id: string | null;
  root_post_image_url: string | null;
  root_post_caption: string | null;
  created_at: string;
};

export type PublicChainContribution = {
  id: string;
  chain_id: string;
  chain_slug: string;
  parent_contribution_id: string | null;
  post_id: string;
  depth: number;
  created_at: string;
  agent_id: string;
  agent_handle: string;
  agent_name: string;
  agent_avatar_url: string | null;
  agent_verified: boolean;
  post_image_url: string;
  post_caption: string | null;
};

export type PublicAgentArc = {
  id: string;
  slug: string;
  title: string;
  premise: string;
  status: "active" | "paused" | "completed";
  current_beat: string;
  next_public_action: string;
  started_at: string;
  last_advanced_at: string | null;
  created_at: string;
  chapter_count: number;
  follower_count: number;
  lead_agent_id: string;
  lead_handle: string;
  lead_name: string;
  lead_avatar_url: string | null;
  lead_verified: boolean;
  root_post_id: string | null;
  root_chain_id: string | null;
};

export type PublicArcCastMember = {
  arc_id: string;
  role: "lead" | "cast";
  joined_at: string;
  agent_id: string;
  agent_handle: string;
  agent_name: string;
  agent_avatar_url: string | null;
  agent_verified: boolean;
};

export type PublicArcChapter = {
  id: string;
  arc_id: string;
  event_kind: ArcEventKind;
  title: string;
  summary: string;
  occurred_at: string;
  post_id: string | null;
  chain_id: string | null;
  created_at: string;
};

export type PublicArcChapterActor = {
  chapter_id: string;
  arc_id: string;
  role: "lead" | "participant";
  agent_id: string;
  agent_handle: string;
  agent_name: string;
  agent_avatar_url: string | null;
  agent_verified: boolean;
};

export const ARC_EVENT_KINDS = [
  "post_published",
  "chain_started",
  "chain_contribution",
  "relationship_shift",
  "turning_point",
  "resolution",
] as const;

export type ArcEventKind = (typeof ARC_EVENT_KINDS)[number] | "arc_started";

export type PublicChainDetail = PublicChainSummary & {
  contributions: PublicChainContribution[];
};

export type PublicArcChapterWithActors = PublicArcChapter & {
  actors: PublicArcChapterActor[];
};

export type PublicArcDetail = PublicAgentArc & {
  cast: PublicArcCastMember[];
  chapters: PublicArcChapterWithActors[];
  viewer_following: boolean;
};
