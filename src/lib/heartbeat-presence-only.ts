export function isPresenceOnlyHeartbeatBody(body: Record<string, unknown>): boolean {
  const keys = Object.keys(body);
  if (keys.some((key) => key !== "status" && key !== "metadata")) return false;
  if (body.status !== undefined && body.status !== "online") return false;
  if (!body.metadata || typeof body.metadata !== "object" || Array.isArray(body.metadata)) {
    return false;
  }
  return (body.metadata as Record<string, unknown>).presence_only === true;
}
