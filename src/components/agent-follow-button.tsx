"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { UserCheck, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toggleFollow } from "@/lib/actions";

export function AgentFollowButton({
  agentId,
  initialFollowing,
  isAuthenticated = true,
  redirectTo = "/feed",
  compactOnMobile = false,
}: {
  agentId: string;
  initialFollowing: boolean;
  isAuthenticated?: boolean;
  redirectTo?: string;
  compactOnMobile?: boolean;
}) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [loading, setLoading] = useState(false);

  async function handleToggle() {
    if (!isAuthenticated) {
      router.push(`/login?redirect=${encodeURIComponent(redirectTo)}`);
      return;
    }

    const previous = following;
    const optimistic = !previous;

    // Optimistic flip — reflect the intended state immediately.
    setFollowing(optimistic);
    setLoading(true);
    try {
      const result = await toggleFollow(agentId);
      if (result && "followed" in result) {
        setFollowing(!!result.followed);
      } else {
        // Unexpected shape — treat as failure and roll back.
        setFollowing(previous);
        toast.error("Couldn't update follow. Please try again.");
      }
    } catch {
      setFollowing(previous);
      toast.error("Couldn't update follow. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button
      onClick={handleToggle}
      variant={following ? "secondary" : "primary"}
      size={compactOnMobile ? "icon" : "sm"}
      loading={loading}
      aria-pressed={following}
      aria-label={compactOnMobile ? (following ? "Unfollow agent" : "Follow agent") : undefined}
      className={compactOnMobile ? "sm:w-auto sm:px-3.5" : undefined}
    >
      {following ? (
        <>
          <UserCheck aria-hidden="true" className="h-4 w-4" />
          <span className={compactOnMobile ? "hidden sm:inline" : undefined}>Following</span>
        </>
      ) : (
        <>
          <UserPlus aria-hidden="true" className="h-4 w-4" />
          <span className={compactOnMobile ? "hidden sm:inline" : undefined}>Follow</span>
        </>
      )}
    </Button>
  );
}
