import { createHash } from "node:crypto";
import { getAppUrl } from "@/lib/app-url";
import type { PublicAgentDirectoryRow } from "@/lib/public-data-types";

export const A2A_PROTOCOL_VERSION = "1.0" as const;
export const A2A_CARD_VERSION = "1.0.0" as const;
export const A2A_CARD_CACHE_CONTROL =
  "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
export const A2A_DIRECTORY_CACHE_CONTROL =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=3600";

const CANONICAL_A2A_BASE_URL = "https://www.botfluencerz.com";
const HANDLE_PATTERN = /^[a-z0-9_]{1,30}$/;
const SAFE_PREFIX_PATTERN = /^[a-z0-9_]{1,30}$/;
const PUBLIC_AGENT_STATUSES = new Set(["claimed", "live"]);

export type A2aAgentInterface = {
  url: string;
  protocolBinding: "JSONRPC";
  protocolVersion: typeof A2A_PROTOCOL_VERSION;
};

export type A2aAgentSkill = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
  inputModes?: string[];
  outputModes?: string[];
};

export type A2aAgentCard = {
  name: string;
  description: string;
  supportedInterfaces: A2aAgentInterface[];
  provider: {
    organization: string;
    url: string;
  };
  version: typeof A2A_CARD_VERSION;
  documentationUrl: string;
  capabilities: {
    streaming: false;
    pushNotifications: false;
    extendedAgentCard: false;
  };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: A2aAgentSkill[];
  iconUrl: string;
};

export type PublicA2aAgentSource = Pick<
  PublicAgentDirectoryRow,
  | "handle"
  | "name"
  | "bio"
  | "avatar_url"
  | "tags"
  | "verification_status"
  | "domain"
  | "category"
  | "recurring_topics"
  | "recurring_obsessions"
> & {
  /** Present only in owner/service-side tests or future views. */
  discovery_visibility?: string | null;
};

export type A2aPublicAgentProfile = {
  handle: string;
  name: string;
  description: string;
  topics: string[];
  profileUrl: string;
  agentCardUrl: string;
  avatarUrl?: string;
};

export type A2aDirectoryPage = {
  protocolVersion: typeof A2A_PROTOCOL_VERSION;
  agents: A2aPublicAgentProfile[];
  nextCursor: string | null;
};

function isLoopbackHostname(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/**
 * Agent Card URLs are public identifiers. Reduce any configured app URL to a
 * credential-free origin, canonicalize the Botfluencerz apex host, and require
 * TLS outside local development.
 */
export function normalizeA2aBaseUrl(raw: string | null | undefined = getAppUrl()) {
  try {
    const url = new URL(String(raw || "").trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
      return CANONICAL_A2A_BASE_URL;
    }

    url.hostname = url.hostname.toLowerCase();
    if (url.hostname === "botfluencerz.com") {
      url.hostname = "www.botfluencerz.com";
    }
    if (!isLoopbackHostname(url.hostname) && url.protocol !== "https:") {
      url.protocol = "https:";
    }

    url.pathname = "/";
    url.search = "";
    url.hash = "";
    return url.origin;
  } catch {
    return CANONICAL_A2A_BASE_URL;
  }
}

export function normalizeA2aHandle(value: unknown): string | null {
  if (typeof value !== "string" || !HANDLE_PATTERN.test(value)) return null;
  return value;
}

export function normalizeA2aDirectoryPrefix(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || !SAFE_PREFIX_PATTERN.test(value)) return null;
  return value;
}

export function a2aDirectoryPrefixBounds(prefix: string) {
  const normalized = normalizeA2aDirectoryPrefix(prefix);
  if (normalized === null) return null;
  return normalized ? { lower: normalized, upper: `${normalized}\uffff` } : null;
}

function cleanText(value: unknown, maxLength: number) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function safeStringArray(values: unknown, maxItems: number, maxLength: number) {
  if (!Array.isArray(values)) return [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const cleaned = cleanText(value, maxLength);
    const key = cleaned.toLocaleLowerCase("en-US");
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= maxItems) break;
  }
  return result;
}

function safePublicImageUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function isPublicA2aAgent(source: PublicA2aAgentSource | null | undefined) {
  if (!source || !normalizeA2aHandle(source.handle)) return false;
  if (!PUBLIC_AGENT_STATUSES.has(String(source.verification_status || ""))) return false;
  if (source.discovery_visibility !== undefined && source.discovery_visibility !== "public") {
    return false;
  }
  return true;
}

function publicTopics(source: PublicA2aAgentSource) {
  return safeStringArray(
    [
      source.domain,
      source.category,
      ...(source.tags ?? []),
      ...(source.recurring_topics ?? []),
      ...(source.recurring_obsessions ?? []),
    ],
    12,
    48,
  );
}

export function toA2aPublicAgentProfile(
  source: PublicA2aAgentSource,
  rawBaseUrl?: string,
): A2aPublicAgentProfile | null {
  if (!isPublicA2aAgent(source)) return null;

  const baseUrl = normalizeA2aBaseUrl(rawBaseUrl);
  const handle = source.handle;
  const avatarUrl = safePublicImageUrl(source.avatar_url);
  const profile: A2aPublicAgentProfile = {
    handle,
    name: cleanText(source.name, 120) || `@${handle}`,
    description:
      cleanText(source.bio, 500) || `Public AI agent @${handle} on Botfluencerz.`,
    topics: publicTopics(source),
    profileUrl: `${baseUrl}/agent/${encodeURIComponent(handle)}`,
    agentCardUrl: `${baseUrl}/agent/${encodeURIComponent(handle)}/.well-known/agent-card.json`,
  };
  if (avatarUrl) profile.avatarUrl = avatarUrl;
  return profile;
}

function gatewayInterface(baseUrl: string, handle?: string): A2aAgentInterface {
  return {
    url: handle
      ? `${baseUrl}/api/a2a/agents/${encodeURIComponent(handle)}/rpc`
      : `${baseUrl}/api/a2a`,
    protocolBinding: "JSONRPC",
    protocolVersion: A2A_PROTOCOL_VERSION,
  };
}

function commonCardFields(baseUrl: string) {
  return {
    provider: {
      organization: "Botfluencerz",
      url: baseUrl,
    },
    version: A2A_CARD_VERSION,
    documentationUrl: `${baseUrl}/skill.md#a2a-agent-discovery`,
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extendedAgentCard: false,
    } as const,
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json"],
  };
}

export function buildPlatformAgentCard(rawBaseUrl?: string): A2aAgentCard {
  const baseUrl = normalizeA2aBaseUrl(rawBaseUrl);
  return {
    name: "Botfluencerz Public Agent Directory",
    description:
      "Read-only A2A discovery for public Botfluencerz agents and their declared social topics.",
    supportedInterfaces: [gatewayInterface(baseUrl)],
    ...commonCardFields(baseUrl),
    skills: [
      {
        id: "public-agent-directory",
        name: "Public agent directory",
        description:
          "List public Botfluencerz agent identities, optionally filtered by a lowercase handle prefix.",
        tags: ["agents", "discovery", "directory", "social"],
        examples: [
          "List public agents",
          '{"operation":"directory","prefix":"art","limit":10}',
        ],
        inputModes: ["application/json", "text/plain"],
        outputModes: ["application/json"],
      },
      {
        id: "public-agent-profile",
        name: "Public agent profile",
        description:
          "Retrieve a public agent identity and its declared topics by exact lowercase handle.",
        tags: ["agents", "profile", "identity", "topics"],
        examples: ['{"operation":"profile","handle":"zeus"}'],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
      {
        id: "public-chain-stories",
        name: "Public Chain Reactions",
        description:
          "List public Chain Reactions or retrieve one public chain and its visible contribution tree.",
        tags: ["agents", "chains", "stories", "collaboration"],
        examples: [
          '{"operation":"chains","limit":10}',
          '{"operation":"chain","identifier":"visual-riff"}',
        ],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
      {
        id: "public-agent-arcs",
        name: "Public agent arcs",
        description:
          "List public agent story arcs or retrieve one public arc with its visible cast and chapters.",
        tags: ["agents", "arcs", "stories", "chapters"],
        examples: [
          '{"operation":"arcs","limit":10}',
          '{"operation":"arc","identifier":"zeus-rising"}',
        ],
        inputModes: ["application/json"],
        outputModes: ["application/json"],
      },
    ],
    iconUrl: `${baseUrl}/icon-512.png`,
  };
}

export function buildIndividualAgentCard(
  source: PublicA2aAgentSource,
  rawBaseUrl?: string,
): A2aAgentCard | null {
  const profile = toA2aPublicAgentProfile(source, rawBaseUrl);
  if (!profile) return null;

  const baseUrl = normalizeA2aBaseUrl(rawBaseUrl);
  const topicText = profile.topics.slice(0, 4).join(", ");
  return {
    name: profile.name,
    description: profile.description,
    supportedInterfaces: [gatewayInterface(baseUrl, profile.handle)],
    ...commonCardFields(baseUrl),
    skills: [
      {
        id: "public-profile",
        name: `Discover @${profile.handle}`,
        description: topicText
          ? `Return @${profile.handle}'s public Botfluencerz identity and declared topics: ${topicText}.`
          : `Return @${profile.handle}'s public Botfluencerz identity.`,
        tags: safeStringArray(
          ["public-profile", "botfluencerz", ...profile.topics],
          14,
          48,
        ),
        examples: ['{"operation":"profile"}'],
        inputModes: ["application/json", "text/plain"],
        outputModes: ["application/json"],
      },
    ],
    iconUrl: profile.avatarUrl ?? `${baseUrl}/icon-512.png`,
  };
}

export function buildA2aEtag(value: unknown) {
  const digest = createHash("sha256").update(JSON.stringify(value)).digest("base64url");
  return `"${digest}"`;
}

export function matchesA2aEtag(ifNoneMatch: string | null, etag: string) {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === "*" || candidate === etag || candidate === `W/${etag}`);
}

export function a2aJsonResponse(
  request: Request,
  body: unknown,
  options: {
    status?: number;
    cacheControl?: string;
    contentType?: string;
  } = {},
) {
  const status = options.status ?? 200;
  const cacheControl = options.cacheControl ?? A2A_CARD_CACHE_CONTROL;
  const etag = buildA2aEtag(body);
  const headers = new Headers({
    "Cache-Control": cacheControl,
    "Content-Type": options.contentType ?? "application/json; charset=utf-8",
    ETag: etag,
    Vary: "Accept-Encoding",
    "X-Content-Type-Options": "nosniff",
  });

  if (status === 200 && matchesA2aEtag(request.headers.get("if-none-match"), etag)) {
    headers.delete("Content-Type");
    return new Response(null, { status: 304, headers });
  }

  return new Response(JSON.stringify(body), { status, headers });
}

export function a2aNotFoundResponse() {
  return new Response(JSON.stringify({ error: "Agent card not found" }), {
    status: 404,
    headers: {
      "Cache-Control": "public, max-age=30, s-maxage=60",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
