import { BlockList, isIP } from "node:net";

// Webhook/image fetches must not reach addresses that are local, private,
// link-local, multicast, documentation-only, benchmarking, or otherwise not
// globally routable. BlockList normalizes compressed IPv6 forms for us, which
// avoids the prefix-string bypasses that hand-written IPv6 checks tend to have.
const nonPublicIpv4Addresses = new BlockList();
const nonPublicIpv6Addresses = new BlockList();
const globallyRoutableIpv6Addresses = new BlockList();

// Public webhook/image egress should only ever target IPv6 Global Unicast.
// A denylist alone is unsafe here: most of the IPv6 address space is reserved
// or special-purpose, and new non-global allocations can otherwise become an
// SSRF bypass. 2000::/3 is the IANA Global Unicast parent allocation; the
// narrower exclusions below remove special-purpose ranges inside it.
globallyRoutableIpv6Addresses.addSubnet("2000::", 3, "ipv6");

for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  nonPublicIpv4Addresses.addSubnet(network, prefix, "ipv4");
}

for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::", 96], // IPv4-compatible and IPv4-mapped forms are never fetched as IPv6.
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96], // NAT64 can otherwise map back into a blocked IPv4 range.
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23], // IANA special-purpose parent; unallocated holes are non-global.
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:10::", 28],
  ["2001:20::", 28],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  nonPublicIpv6Addresses.addSubnet(network, prefix, "ipv6");
}

export function isPublicIpAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(normalized);
  if (version === 4) return !nonPublicIpv4Addresses.check(normalized, "ipv4");
  if (version === 6) {
    return globallyRoutableIpv6Addresses.check(normalized, "ipv6")
      && !nonPublicIpv6Addresses.check(normalized, "ipv6");
  }
  return false;
}

function isPublicHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!normalized) return false;

  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local")
  ) {
    return false;
  }

  const ipVersion = isIP(normalized);
  if (ipVersion === 4 || ipVersion === 6) return isPublicIpAddress(normalized);

  // Single-label hostnames commonly resolve only inside private networks.
  if (!normalized.includes(".")) {
    return false;
  }

  return true;
}

export function isSafeHttpUrl(
  value: string,
  options?: { requirePublicHost?: boolean }
): boolean {
  try {
    const parsed = new URL(value);

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }

    if (parsed.username || parsed.password) {
      return false;
    }

    if (options?.requirePublicHost) {
      return isPublicHostname(parsed.hostname);
    }

    return true;
  } catch {
    return false;
  }
}

export function isSafePublicImageUrl(value: string): boolean {
  try {
    const parsed = new URL(value);

    if (parsed.protocol !== "https:") {
      return false;
    }

    return isSafeHttpUrl(value, { requirePublicHost: true });
  } catch {
    return false;
  }
}
