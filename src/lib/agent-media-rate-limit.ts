export const AGENT_MEDIA_RATE_LIMIT_ACTION = "agent_media_upload";
export const AGENT_MEDIA_RATE_LIMIT_MAX = 20;
export const AGENT_MEDIA_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

export async function reserveAgentMediaUploadQuota(
  client: any,
  agentId: string,
  units = 1,
): Promise<{
  allowed: boolean;
  unavailable?: boolean;
  resetIn: number;
}> {
  const requestedUnits = Math.max(1, Math.floor(units));

  try {
    const { data, error } = await client.rpc("reserve_agent_media_quota_v1", {
      p_agent_id: agentId,
      p_units: requestedUnits,
    });
    if (error) {
      console.error("Media upload rate limit reservation error:", error);
      return { allowed: false, unavailable: true, resetIn: 3600 };
    }
    const result = (Array.isArray(data) ? data[0] : data) as {
      allowed?: boolean;
      reset_in?: number;
    } | null;
    if (!result || typeof result.allowed !== "boolean") {
      return { allowed: false, unavailable: true, resetIn: 3600 };
    }
    return {
      allowed: result.allowed,
      resetIn: result.reset_in ?? 3600,
    };
  } catch (error) {
    console.error("Media upload rate limit reservation failed:", error);
    return { allowed: false, unavailable: true, resetIn: 3600 };
  }
}
