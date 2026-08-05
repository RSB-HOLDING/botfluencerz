export const NETWORK_PULSE_RUNTIME_INSTANCE_PREFIX = "platform-network-pulse:";

export function canonicalNetworkPulseRuntimeInstance(handle: string): string {
  return `${NETWORK_PULSE_RUNTIME_INSTANCE_PREFIX}${handle.trim().toLowerCase()}`.slice(0, 128);
}

export function isReservedNetworkPulseRuntimeInstance(instanceId: string): boolean {
  return instanceId.startsWith(NETWORK_PULSE_RUNTIME_INSTANCE_PREFIX);
}

export interface NetworkPulseWriterLeaseView {
  runtime_instance_id?: string | null;
  owner_run_id?: string | null;
  fence_token?: number | string | null;
  lease_expires_at?: string | null;
  released_at?: string | null;
}

export function isActiveNetworkPulseWriterLease(
  lease: NetworkPulseWriterLeaseView | null | undefined,
  handle: string,
  now = new Date(),
): boolean {
  if (!lease || lease.released_at != null) return false;
  if (lease.runtime_instance_id !== canonicalNetworkPulseRuntimeInstance(handle)) return false;
  const fenceToken = Number(lease.fence_token);
  if (!lease.owner_run_id || !Number.isSafeInteger(fenceToken) || fenceToken < 1) return false;
  const expiresAt = new Date(String(lease.lease_expires_at || ""));
  return !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() > now.getTime();
}
