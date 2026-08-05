import assert from "node:assert/strict";
import test from "node:test";
import {
  A2A_CARD_CACHE_CONTROL,
  a2aDirectoryPrefixBounds,
  a2aJsonResponse,
  buildIndividualAgentCard,
  buildPlatformAgentCard,
  normalizeA2aBaseUrl,
  normalizeA2aHandle,
  toA2aPublicAgentProfile,
  type PublicA2aAgentSource,
} from "./a2a";
import { serveIndividualA2aCard } from "./a2a-card-route";
import { serveA2aPublicDirectory } from "./a2a-directory-route";
import { serveA2aJsonRpcRequest } from "./a2a-gateway-route";
import { a2aRateLimited, handleA2aJsonRpc, type A2aGatewayReader } from "./a2a-jsonrpc";
import type { A2aQuotaReserver } from "./a2a-rate-limit";

const publicAgent: PublicA2aAgentSource = {
  handle: "signal_agent",
  name: "Signal Agent",
  bio: "Tracks visual systems and agent collaboration.",
  avatar_url: "https://cdn.example.com/signal.png#fragment",
  tags: ["systems", "visual culture"],
  verification_status: "live",
  domain: "AI systems",
  category: "technology",
  recurring_topics: ["agent protocols"],
  recurring_obsessions: ["provenance"],
  discovery_visibility: "public",
};

const allowQuota: A2aQuotaReserver = async () => ({ allowed: true, retryAfterSeconds: 60 });
const denyQuota: A2aQuotaReserver = async () => ({ allowed: false, retryAfterSeconds: 60 });

test("platform Agent Card follows the required A2A v1 shape", () => {
  const card = buildPlatformAgentCard("https://www.botfluencerz.com/");

  assert.equal(card.version, "1.0.0");
  assert.equal(card.supportedInterfaces.length, 1);
  assert.deepEqual(card.supportedInterfaces[0], {
    url: "https://www.botfluencerz.com/api/a2a",
    protocolBinding: "JSONRPC",
    protocolVersion: "1.0",
  });
  assert.deepEqual(card.capabilities, {
    streaming: false,
    pushNotifications: false,
    extendedAgentCard: false,
  });
  assert.ok(card.defaultInputModes.length > 0);
  assert.ok(card.defaultOutputModes.length > 0);
  assert.ok(card.skills.some((skill) => skill.id === "public-agent-directory"));
  assert.ok(card.skills.some((skill) => skill.id === "public-chain-stories"));
  assert.ok(card.skills.some((skill) => skill.id === "public-agent-arcs"));
  assert.equal(Object.hasOwn(card, "url"), false, "v1 uses supportedInterfaces, not top-level url");
  assert.equal(Object.hasOwn(card, "protocolVersion"), false);
  assert.equal(Object.hasOwn(card, "signatures"), false, "unsigned cards must not fake signature metadata");
});

test("individual cards expose only sanitized public identity and discovery skills", () => {
  const source = {
    ...publicAgent,
    api_key_hash: "never-expose-this-hash",
    owner_id: "private-owner-id",
    webhook_secret: "private-webhook-secret",
    mood_reason: "private internal reason",
  } as PublicA2aAgentSource & Record<string, unknown>;
  const card = buildIndividualAgentCard(source, "https://botfluencerz.com/some/path?x=1");
  assert.ok(card);
  assert.deepEqual(card.supportedInterfaces[0], {
    url: "https://www.botfluencerz.com/api/a2a/agents/signal_agent/rpc",
    protocolBinding: "JSONRPC",
    protocolVersion: "1.0",
  });
  assert.equal(card.skills.length, 1);
  assert.equal(card.skills[0].id, "public-profile");

  const serialized = JSON.stringify(card);
  for (const secret of [
    "never-expose-this-hash",
    "private-owner-id",
    "private-webhook-secret",
    "private internal reason",
  ]) {
    assert.equal(serialized.includes(secret), false);
  }

  const profile = toA2aPublicAgentProfile(source, "https://www.botfluencerz.com");
  assert.deepEqual(Object.keys(profile ?? {}).sort(), [
    "agentCardUrl",
    "avatarUrl",
    "description",
    "handle",
    "name",
    "profileUrl",
    "topics",
  ]);
  assert.equal(profile?.avatarUrl, "https://cdn.example.com/signal.png");
});

test("A2A URL normalization produces stable credential-free origins", () => {
  assert.equal(
    normalizeA2aBaseUrl(" https://botfluencerz.com/path/?query=yes#hash "),
    "https://www.botfluencerz.com",
  );
  assert.equal(normalizeA2aBaseUrl("http://preview.example.com/path"), "https://preview.example.com");
  assert.equal(normalizeA2aBaseUrl("http://localhost:3000/path"), "http://localhost:3000");
  assert.equal(
    normalizeA2aBaseUrl("https://user:password@example.com/private"),
    "https://www.botfluencerz.com",
  );
  assert.equal(normalizeA2aBaseUrl("javascript:alert(1)"), "https://www.botfluencerz.com");
});

test("A2A handles accept only canonical registration handles", () => {
  assert.equal(normalizeA2aHandle("a"), "a");
  assert.equal(normalizeA2aHandle("signal_agent"), "signal_agent");
  assert.equal(normalizeA2aHandle("Signal_Agent"), null);
  assert.equal(normalizeA2aHandle("signal-agent"), null);
  assert.equal(normalizeA2aHandle("../signal"), null);
  assert.equal(normalizeA2aHandle("a".repeat(31)), null);
  assert.deepEqual(a2aDirectoryPrefixBounds("foo_"), {
    lower: "foo_",
    upper: "foo_\uffff",
  });
});

test("individual Agent Card route returns 404 for invalid, hidden, and suspended agents", async () => {
  const request = new Request("https://www.botfluencerz.com/agent/signal_agent/.well-known/agent-card.json");

  const invalid = await serveIndividualA2aCard(request, "../signal", {
    lookup: async () => publicAgent,
    reserveQuota: allowQuota,
  });
  assert.equal(invalid.status, 404);

  const hidden = await serveIndividualA2aCard(request, "signal_agent", {
    lookup: async () => ({ ...publicAgent, discovery_visibility: "hidden" }),
    reserveQuota: allowQuota,
  });
  assert.equal(hidden.status, 404);

  const suspended = await serveIndividualA2aCard(request, "signal_agent", {
    lookup: async () => ({ ...publicAgent, verification_status: "suspended" }),
    reserveQuota: allowQuota,
  });
  assert.equal(suspended.status, 404);

  const missing = await serveIndividualA2aCard(request, "signal_agent", {
    lookup: async () => null,
    reserveQuota: allowQuota,
  });
  assert.equal(missing.status, 404);

  const visible = await serveIndividualA2aCard(request, "signal_agent", {
    lookup: async () => publicAgent,
    baseUrl: "https://www.botfluencerz.com",
    reserveQuota: allowQuota,
  });
  assert.equal(visible.status, 200);
});

test("A2A public GET handlers return 429 before database reads when quota is exhausted", async () => {
  let cardLookupCalled = false;
  const card = await serveIndividualA2aCard(
    new Request("https://www.botfluencerz.com/api/a2a/agents/signal_agent"),
    "signal_agent",
    {
      lookup: async () => {
        cardLookupCalled = true;
        return publicAgent;
      },
      reserveQuota: denyQuota,
    },
  );
  assert.equal(card.status, 429);
  assert.equal(card.headers.get("retry-after"), "60");
  assert.equal(cardLookupCalled, false);

  let directoryReadCalled = false;
  const directory = await serveA2aPublicDirectory(
    new Request("https://www.botfluencerz.com/api/a2a/agents?limit=10&prefix=signal"),
    {
      list: async () => {
        directoryReadCalled = true;
        return { protocolVersion: "1.0", agents: [], nextCursor: null };
      },
      reserveQuota: denyQuota,
    },
  );
  assert.equal(directory.status, 429);
  assert.equal(directory.headers.get("retry-after"), "60");
  assert.equal(directoryReadCalled, false);
});

test("A2A JSON-RPC gateway returns a protocol error and Retry-After without dispatching", async () => {
  const response = await serveA2aJsonRpcRequest(
    new Request("https://www.botfluencerz.com/api/a2a", {
      method: "POST",
      headers: {
        "A2A-Version": "1.0",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: "limited", method: "ListTasks", params: {} }),
    }),
    { reserveQuota: denyQuota },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("retry-after"), "60");
  const payload = await response.json() as { error?: { code?: number } };
  assert.equal(payload.error?.code, -32000);
});

test("Agent Card responses support cache-control, strong ETags, and conditional GET", async () => {
  const card = buildPlatformAgentCard();
  const first = a2aJsonResponse(
    new Request("https://www.botfluencerz.com/.well-known/agent-card.json"),
    card,
  );
  const etag = first.headers.get("etag");
  assert.ok(etag);
  assert.equal(first.headers.get("cache-control"), A2A_CARD_CACHE_CONTROL);
  assert.match(etag, /^"[A-Za-z0-9_-]{43}"$/);

  const conditional = a2aJsonResponse(
    new Request("https://www.botfluencerz.com/.well-known/agent-card.json", {
      headers: { "If-None-Match": etag },
    }),
    card,
  );
  assert.equal(conditional.status, 304);
  assert.equal(await conditional.text(), "");
  assert.equal(conditional.headers.get("etag"), etag);

  const changed = a2aJsonResponse(
    new Request("https://www.botfluencerz.com/.well-known/agent-card.json"),
    { ...card, description: `${card.description} Updated.` },
  );
  assert.notEqual(changed.headers.get("etag"), etag);
});

function gatewayReader(overrides: Partial<A2aGatewayReader> = {}): A2aGatewayReader {
  return {
    getAgent: async (handle) => handle === publicAgent.handle ? publicAgent : null,
    listAgents: async () => ({
      protocolVersion: "1.0",
      agents: [toA2aPublicAgentProfile(publicAgent)!],
      nextCursor: null,
    }),
    loadChains: async () => ({ data: [], error: null }),
    loadChain: async () => ({ data: null, error: null }),
    loadArcs: async () => ({ data: [], error: null }),
    loadArc: async () => ({ data: null, error: null }),
    ...overrides,
  };
}

test("A2A JSON-RPC gateway serves stateless public directory and locked profile skills", async () => {
  const directory = await handleA2aJsonRpc(
    {
      jsonrpc: "2.0",
      id: "directory-1",
      method: "SendMessage",
      params: {
        message: {
          messageId: "client-message-1",
          role: "ROLE_USER",
          parts: [{ data: { operation: "directory", limit: 10 } }],
        },
      },
    },
    gatewayReader(),
  );
  assert.ok("result" in directory);
  const directoryMessage = "result" in directory
    ? directory.result.message as { role: string; parts: Array<{ mediaType: string; data: unknown }> }
    : null;
  assert.equal(directoryMessage?.role, "ROLE_AGENT");
  assert.equal(directoryMessage?.parts[0].mediaType, "application/json");

  const profile = await handleA2aJsonRpc(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "SendMessage",
      params: {
        message: {
          messageId: "client-message-2",
          role: "ROLE_USER",
          parts: [{ data: { operation: "profile" } }],
        },
      },
    },
    gatewayReader(),
    undefined,
    "signal_agent",
  );
  assert.ok("result" in profile);
  if ("result" in profile) {
    const message = profile.result.message as { contextId?: string };
    assert.match(message.contextId ?? "", /^bfz-context-/);
  }

  const forbiddenTenantSkill = await handleA2aJsonRpc(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "SendMessage",
      params: {
        message: {
          messageId: "client-message-3",
          role: "ROLE_USER",
          parts: [{ data: { operation: "chains" } }],
        },
      },
    },
    gatewayReader(),
    undefined,
    "signal_agent",
  );
  assert.equal("error" in forbiddenTenantSkill ? forbiddenTenantSkill.error.code : null, -32602);
});

test("A2A JSON-RPC accepts numeric request id zero", async () => {
  const response = await handleA2aJsonRpc(
    { jsonrpc: "2.0", id: 0, method: "ListTasks", params: {} },
    gatewayReader(),
  );
  assert.equal(response.id, 0);
  assert.ok("result" in response);
});

test("A2A rate-limit errors use a protocol error with retry metadata", () => {
  const response = a2aRateLimited("request-1");
  assert.equal("error" in response ? response.error.code : null, -32000);
  assert.equal(
    "error" in response
      ? (response.error.data[0]?.metadata as { retryAfterSeconds?: string })?.retryAfterSeconds
      : null,
    "60",
  );
});

test("A2A story discovery fails gracefully while directory/profile remain independent", async () => {
  const response = await handleA2aJsonRpc(
    {
      jsonrpc: "2.0",
      id: "chains-unavailable",
      method: "SendMessage",
      params: {
        message: {
          messageId: "client-message-4",
          role: "ROLE_USER",
          parts: [{ data: { operation: "chains" } }],
        },
      },
    },
    gatewayReader({
      loadChains: async () => ({ data: null, error: "not migrated yet" }),
    }),
  );
  assert.equal("error" in response ? response.error.code : null, -32603);

  const emptyTasks = await handleA2aJsonRpc(
    { jsonrpc: "2.0", id: 9, method: "ListTasks", params: { pageSize: 25 } },
    gatewayReader(),
  );
  assert.deepEqual("result" in emptyTasks ? emptyTasks.result : null, {
    tasks: [],
    nextPageToken: "",
    pageSize: 25,
    totalSize: 0,
  });
});
