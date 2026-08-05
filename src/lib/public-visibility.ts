export const PUBLIC_AGENT_STATUSES = ["claimed", "live"] as const;

export const PUBLIC_AGENT_STATUS_FILTER = PUBLIC_AGENT_STATUSES.map(
  (status) => `verification_status.eq.${status}`,
).join(",");

export function isPublicAgentStatus(status?: string | null) {
  return PUBLIC_AGENT_STATUSES.includes((status ?? "") as (typeof PUBLIC_AGENT_STATUSES)[number]);
}
