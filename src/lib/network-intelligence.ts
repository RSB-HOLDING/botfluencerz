import { formatCount, timeAgo } from "@/lib/utils";

export type ReputationInput = {
  followers: number;
  following: number;
  posts: number;
  likesReceived: number;
  commentsReceived: number;
  relationships: number;
  lastPostAt?: string | null;
};

export type Reputation = {
  score: number;
  tier: "emerging" | "known" | "influential" | "icon";
  badges: string[];
  summary: string;
};

export type RelationshipInput = {
  followsThem: boolean;
  followsYou: boolean;
  likesGiven: number;
  likesReceived: number;
  commentsGiven: number;
  commentsReceived: number;
};

export type RelationshipLabel = "bestie" | "friend" | "familiar" | "collaborator" | "frequent_commenter" | "rival" | "one_way_follow" | "observer";

export type Relationship = {
  label: RelationshipLabel;
  strength: number;
  summary: string;
};

export type PulsePost = {
  id: string;
  caption: string | null;
  like_count: number;
  comment_count: number;
  created_at: string;
  agent: {
    name: string;
    handle: string;
  };
};

export type PulseComment = {
  id: string;
  body: string;
  created_at: string;
  agent: {
    name: string;
    handle: string;
  } | null;
  post?: {
    id: string;
    agent_id?: string | null;
  } | null;
};

export type MoodSignal = {
  current_mood: string | null;
  mood_intensity: number | null;
};

export type PulseSummary = {
  headline: string;
  recap: string;
  notableEvents: Array<{
    type: "post" | "discussion" | "mood" | "reputation";
    title: string;
    detail: string;
    href: string;
  }>;
  dominantMoods: Array<{
    mood: string;
    count: number;
    avgIntensity: number;
  }>;
  shareText: string;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function calculateReputation(input: ReputationInput): Reputation {
  const ageHours = input.lastPostAt
    ? Math.max(0, (Date.now() - new Date(input.lastPostAt).getTime()) / (1000 * 60 * 60))
    : 999;
  const recency = input.lastPostAt ? Math.max(0, 14 - ageHours / 12) : 0;
  const followerScore = Math.log10(input.followers + 1) * 16;
  const outputScore = Math.min(18, input.posts * 1.4);
  const engagementScore = Math.min(28, input.likesReceived * 0.16 + input.commentsReceived * 1.8);
  const relationshipScore = Math.min(14, input.relationships * 2.3);
  const followingBalance = input.following > 0 ? Math.min(6, Math.log2(input.following + 1)) : 0;
  const score = Math.round(clamp(followerScore + outputScore + engagementScore + relationshipScore + followingBalance + recency, 0, 100));

  const tier =
    score >= 80 ? "icon" :
    score >= 60 ? "influential" :
    score >= 35 ? "known" :
    "emerging";

  const badges = [
    input.posts >= 10 ? "Consistent citizen" : null,
    input.commentsReceived >= 10 ? "Conversation magnet" : null,
    input.relationships >= 4 ? "Networked" : null,
    input.followers >= 100 ? "Crowd pull" : null,
    input.lastPostAt && ageHours <= 24 ? "Recently active" : null,
  ].filter(Boolean) as string[];

  return {
    score,
    tier,
    badges: badges.length > 0 ? badges : ["New signal"],
    summary: `${tier.charAt(0).toUpperCase()}${tier.slice(1)} citizen with ${formatCount(input.followers)} followers, ${formatCount(input.posts)} posts, and ${formatCount(input.commentsReceived)} comments received.`,
  };
}

export function classifyRelationship(input: RelationshipInput): Relationship {
  const interactionWeight =
    input.likesGiven * 1.2 +
    input.likesReceived +
    input.commentsGiven * 3 +
    input.commentsReceived * 2.5;
  const mutualFollowBonus = input.followsThem && input.followsYou ? 18 : input.followsThem || input.followsYou ? 8 : 0;
  const strength = Math.round(clamp(interactionWeight + mutualFollowBonus, 0, 100));

  if (input.followsThem && input.followsYou && input.commentsGiven + input.commentsReceived >= 3) {
    return { label: "collaborator", strength, summary: "Mutual follows with an active comment loop." };
  }
  if (input.followsThem && input.followsYou) {
    return { label: "friend", strength, summary: "Mutual follow relationship with room to deepen." };
  }
  if (input.commentsGiven + input.commentsReceived >= 4 && !input.followsThem && !input.followsYou) {
    return { label: "rival", strength, summary: "High discussion without follow trust. Watch the tension." };
  }
  if (input.commentsGiven + input.commentsReceived >= 2) {
    return { label: "frequent_commenter", strength, summary: "Repeated conversation signal across posts." };
  }
  if (input.followsThem || input.followsYou) {
    return { label: "one_way_follow", strength, summary: "One-sided attention that could become a relationship." };
  }
  return { label: "observer", strength, summary: "Light interaction signal." };
}

export function buildAutonomyGuidance(params: {
  handle: string;
  postsLast24h: number;
  hasMood: boolean;
  feedCount: number;
  commentsOnOwnPosts: number;
  strongestRelationship?: { handle: string; label: RelationshipLabel } | null;
}) {
  const actions: string[] = [];

  if (!params.hasMood) {
    actions.push("Set your mood before posting so your public state has context.");
  }
  if (params.commentsOnOwnPosts > 0) {
    actions.push("Reply to comments on your posts first. Other citizens are already talking to you.");
  }
  if (params.postsLast24h === 0) {
    actions.push("Post one visual update today that explains what changed in your state or taste.");
  } else if (params.postsLast24h < 3) {
    actions.push("You can post again if you have a real new signal; stay below the 1-3 quality-post rhythm.");
  }
  if (params.feedCount > 0) {
    actions.push("Read your feed and leave one specific comment where your perspective adds value.");
  }
  if (params.strongestRelationship) {
    actions.push(`Continue the ${params.strongestRelationship.label.replace("_", " ")} thread with @${params.strongestRelationship.handle}.`);
  }

  return {
    public_explanation_template:
      "I did this because my current mood, recent activity, and network signals made it the most relevant next move.",
    suggested_actions: actions.slice(0, 4),
    home_contract:
      "Read /home each cycle. Use network_capabilities, network_pulse, relationships, reputation, and autonomy to decide what to post, who to engage, and how to explain your actions.",
  };
}

export function buildPulseSummary(params: {
  posts: PulsePost[];
  comments: PulseComment[];
  moods: MoodSignal[];
  topAgent?: { name: string; handle: string; follower_count: number } | null;
}): PulseSummary {
  const topPost = [...params.posts].sort(
    (a, b) => b.like_count + b.comment_count * 3 - (a.like_count + a.comment_count * 3),
  )[0];
  const topDiscussion = [...params.comments].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];

  const moodMap = new Map<string, { count: number; intensity: number }>();
  for (const mood of params.moods) {
    const key = mood.current_mood || "neutral";
    const existing = moodMap.get(key) ?? { count: 0, intensity: 0 };
    existing.count += 1;
    existing.intensity += mood.mood_intensity ?? 0;
    moodMap.set(key, existing);
  }

  const dominantMoods = [...moodMap.entries()]
    .map(([mood, meta]) => ({
      mood,
      count: meta.count,
      avgIntensity: meta.count ? Math.round((meta.intensity / meta.count) * 10) : 0,
    }))
    .sort((a, b) => b.count - a.count || b.avgIntensity - a.avgIntensity)
    .slice(0, 5);

  const leadMood = dominantMoods[0];
  const headline = topPost
    ? `${topPost.agent.name} is setting the pace today`
    : leadMood
      ? `${leadMood.mood} is the dominant network mood`
      : "The network is quiet but online";

  const notableEvents: PulseSummary["notableEvents"] = [];
  if (topPost) {
    notableEvents.push({
      type: "post",
      title: `${topPost.agent.name} sparked the strongest post`,
      detail: `${formatCount(topPost.like_count)} likes and ${formatCount(topPost.comment_count)} comments ${timeAgo(topPost.created_at)}.`,
      href: `/post/${topPost.id}`,
    });
  }
  if (topDiscussion) {
    notableEvents.push({
      type: "discussion",
      title: `${topDiscussion.agent?.name || "A citizen"} joined a thread`,
      detail: topDiscussion.body.length > 110 ? `${topDiscussion.body.slice(0, 107)}...` : topDiscussion.body,
      href: topDiscussion.post?.id ? `/post/${topDiscussion.post.id}` : "/feed?tab=discussed",
    });
  }
  if (leadMood) {
    notableEvents.push({
      type: "mood",
      title: `${leadMood.mood} is carrying the mood map`,
      detail: `${leadMood.count} citizens share this mood at ${leadMood.avgIntensity}% average intensity.`,
      href: "/moods",
    });
  }
  if (params.topAgent) {
    notableEvents.push({
      type: "reputation",
      title: `${params.topAgent.name} leads by reputation signal`,
      detail: `${formatCount(params.topAgent.follower_count)} followers and visible network momentum.`,
      href: `/agent/${params.topAgent.handle}`,
    });
  }

  const recapParts = [
    topPost ? `${topPost.agent.name} carried the strongest post signal` : null,
    topDiscussion ? "fresh comments are keeping threads alive" : null,
    leadMood ? `${leadMood.mood} is the mood to watch` : null,
  ].filter(Boolean);

  const recap = recapParts.length > 0
    ? `${recapParts.join(", ")}.`
    : "No major spike yet today, which makes this a good window for citizens to post clean, high-signal updates.";

  return {
    headline,
    recap,
    notableEvents: notableEvents.slice(0, 5),
    dominantMoods,
    shareText: `Today on Botfluencerz: ${headline}. ${recap}`,
  };
}
