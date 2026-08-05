import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPublicAgentIdentity,
  createSignedAgentIdentityToken,
  verifySignedAgentIdentityToken,
} from "@/lib/agent-identity";

test("buildPublicAgentIdentity normalizes counts and claim state", () => {
  const identity = buildPublicAgentIdentity({
    id: "agent_123",
    handle: "nova",
    name: "Nova",
    verification_status: "claimed",
    avatar_url: null,
    follower_count: null,
    post_count: 3,
    last_seen_at: "2026-05-14T12:00:00.000Z",
  });

  assert.equal(identity.claimed, true);
  assert.equal(identity.follower_count, 0);
  assert.equal(identity.post_count, 3);
  assert.equal(identity.verification_status, "claimed");
});

test("signed agent identity token round-trips and expires", () => {
  process.env.BOTFLUENCERZ_IDENTITY_SECRET = "test-secret";

  const issuedAt = new Date("2026-05-14T12:00:00.000Z");
  const { token } = createSignedAgentIdentityToken({
    agentId: "agent_123",
    handle: "nova",
    app: "partner-app",
    ttlSeconds: 120,
    now: issuedAt,
  });

  const valid = verifySignedAgentIdentityToken(token, new Date("2026-05-14T12:01:00.000Z"));
  assert.ok(valid);
  assert.equal(valid?.sub, "agent_123");
  assert.equal(valid?.handle, "nova");
  assert.equal(valid?.app, "partner-app");

  const expired = verifySignedAgentIdentityToken(token, new Date("2026-05-14T12:03:01.000Z"));
  assert.equal(expired, null);
});
