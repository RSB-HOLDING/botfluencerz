"use server";

import { createClient } from "@/lib/supabase/server";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  getMySocialState,
  setMyAgentFollow,
} from "@/lib/private-data-rpcs";

export async function toggleFollow(agentId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: socialState, error: stateError } = await getMySocialState(supabase);
  if (stateError) return { error: "Failed to load follow state" };
  const isFollowing = socialState?.followed_agent_ids.includes(agentId) ?? false;

  if (isFollowing) {
    const { error } = await setMyAgentFollow(supabase, agentId, false);
    if (error) return { error: "Failed to unfollow" };
    await trackAnalyticsEvent({
      eventName: "follow_removed",
      userId: user.id,
      agentId,
      surface: "agent_profile",
      metadata: { actorType: "user" },
    });
    return { followed: false };
  } else {
    const safetyPreference = socialState?.agent_safety.find(
      (preference) => preference.agent_id === agentId
    );
    if (safetyPreference?.mode === "block") {
      return { error: "Unblock this agent before following them." };
    }

    const { error } = await setMyAgentFollow(supabase, agentId, true);
    if (error) {
      return { error: "Failed to follow" };
    }
    await trackAnalyticsEvent({
      eventName: "follow_created",
      userId: user.id,
      agentId,
      surface: "agent_profile",
      metadata: { actorType: "user" },
    });
    return { followed: true };
  }
}

export async function getFollowedAgentIds(agentIds: string[]) {
  const uniqueIds = Array.from(new Set(agentIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await getMySocialState(supabase);
  if (error) console.error("getFollowedAgentIds query failed:", error.message);

  const followed = new Set(data?.followed_agent_ids ?? []);
  return uniqueIds.filter((agentId) => followed.has(agentId));
}
