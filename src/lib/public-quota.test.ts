import test from "node:test";
import assert from "node:assert/strict";
import {
  agentActionQuotaSubject,
  publicQuotaSubjectFromEmail,
  publicQuotaSubjectFromIp,
  publicQuotaSubjectFromVoterKey,
  reserveAgentActionQuota,
  reservePublicQuota,
} from "@/lib/public-quota";

const QUOTA_ENV = {
  NODE_ENV: "test",
  BOTFLUENCERZ_QUOTA_HASH_SECRET: `quota-test-${"q".repeat(48)}`,
} as NodeJS.ProcessEnv;

test("public quota subjects are stable, action-scoped hashes of canonical IPs", () => {
  const ipv4 = publicQuotaSubjectFromIp("203.0.113.8", "analytics_track", QUOTA_ENV);
  assert.match(ipv4 ?? "", /^ip:[0-9a-f]{64}$/);
  assert.equal(ipv4?.includes("203.0.113.8"), false);
  assert.equal(
    publicQuotaSubjectFromIp("2001:0db8:0:0:0:0:0:1", "analytics_track", QUOTA_ENV),
    publicQuotaSubjectFromIp("2001:db8::1", "analytics_track", QUOTA_ENV)
  );
  assert.notEqual(
    publicQuotaSubjectFromIp("203.0.113.8", "analytics_track", QUOTA_ENV),
    publicQuotaSubjectFromIp("203.0.113.8", "pulse_subscribe", QUOTA_ENV)
  );
  assert.equal(publicQuotaSubjectFromIp(null, "analytics_track", QUOTA_ENV), null);
  assert.equal(publicQuotaSubjectFromIp("not-an-ip", "analytics_track", QUOTA_ENV), null);
});

test("magic-link email quota subjects are normalized and one-way", () => {
  const first = publicQuotaSubjectFromEmail(
    " Person@Example.com ",
    "auth_magic_link_email",
    QUOTA_ENV,
  );
  const second = publicQuotaSubjectFromEmail(
    "person@example.com",
    "auth_magic_link_email",
    QUOTA_ENV,
  );
  assert.equal(first, second);
  assert.match(first ?? "", /^email:[0-9a-f]{64}$/);
  assert.equal(first?.includes("person@example.com"), false);
  assert.equal(publicQuotaSubjectFromEmail("not-an-email", "auth_magic_link_email", QUOTA_ENV), null);
});

test("quota subjects are HMAC-keyed and fail closed without the production key", () => {
  const alternateEnv = {
    ...QUOTA_ENV,
    BOTFLUENCERZ_QUOTA_HASH_SECRET: `alternate-${"a".repeat(48)}`,
  } as NodeJS.ProcessEnv;
  assert.notEqual(
    publicQuotaSubjectFromIp("203.0.113.8", "analytics_track", QUOTA_ENV),
    publicQuotaSubjectFromIp("203.0.113.8", "analytics_track", alternateEnv),
  );
  assert.equal(
    publicQuotaSubjectFromIp("203.0.113.8", "analytics_track", {
      NODE_ENV: "production",
      VERCEL_ENV: "production",
    } as NodeJS.ProcessEnv),
    null,
  );
});

test("authenticated agent quota subjects are one-way, stable, and lane-scoped", () => {
  const agentId = "10000000-0000-4000-8000-000000000001";
  const follow = agentActionQuotaSubject(agentId, "agent_follow", QUOTA_ENV);
  assert.match(follow ?? "", /^agent:[0-9a-f]{64}$/);
  assert.equal(follow?.includes(agentId), false);
  assert.equal(follow, agentActionQuotaSubject(agentId.toUpperCase(), "agent_follow", QUOTA_ENV));
  assert.notEqual(follow, agentActionQuotaSubject(agentId, "agent_like", QUOTA_ENV));
  assert.equal(agentActionQuotaSubject("not-a-uuid", "agent_like", QUOTA_ENV), null);
});

test("beef-vote quota subjects are voter-scoped, one-way, and action-keyed", () => {
  const voterKey = `ip:${"a".repeat(40)}`;
  const subject = publicQuotaSubjectFromVoterKey(voterKey, "beef_vote", QUOTA_ENV);
  assert.match(subject ?? "", /^voter:[0-9a-f]{64}$/);
  assert.equal(subject?.includes(voterKey), false);
  assert.equal(
    subject,
    publicQuotaSubjectFromVoterKey(` ${voterKey} `, "beef_vote", QUOTA_ENV),
  );
  assert.equal(publicQuotaSubjectFromVoterKey("", "beef_vote", QUOTA_ENV), null);
});

test("public quota wrapper reserves through the atomic RPC", async () => {
  const subject = `ip:${"1".repeat(64)}`;
  const result = await reservePublicQuota(subject, "demo_agent_preview", {
    rpc: async (name, args) => {
      assert.equal(name, "reserve_public_quota_v1");
      assert.deepEqual(args, {
        p_subject: subject,
        p_action: "demo_agent_preview",
      });
      return { data: { allowed: true, remaining: 28, reset_in: 600 }, error: null };
    },
  });
  assert.deepEqual(result, { allowed: true, remaining: 28, resetIn: 600 });
});

test("public quota fails closed without identity or a healthy valid RPC result", async () => {
  let called = false;
  const missing = await reservePublicQuota(null, "pulse_subscribe", {
    rpc: async () => {
      called = true;
      return { data: null, error: null };
    },
  });
  assert.equal(missing.allowed, false);
  assert.equal(missing.unavailable, true);
  assert.equal(called, false);

  const failed = await reservePublicQuota(`ip:${"2".repeat(64)}`, "analytics_track", {
    rpc: async () => ({ data: null, error: { message: "offline" } }),
  });
  assert.equal(failed.allowed, false);
  assert.equal(failed.unavailable, true);

  const malformed = await reservePublicQuota("stable-voter", "root_toggle", {
    rpc: async () => ({ data: { remaining: 20 }, error: null }),
  });
  assert.equal(malformed.allowed, false);
  assert.equal(malformed.unavailable, true);
});

test("agent action quota uses the atomic RPC and preserves exact reset metadata", async () => {
  const agentId = "10000000-0000-4000-8000-000000000001";
  const expectedSubject = agentActionQuotaSubject(agentId, "agent_follow", QUOTA_ENV);
  const result = await reserveAgentActionQuota(
    agentId,
    "agent_follow",
    {
      rpc: async (name, args) => {
        assert.equal(name, "reserve_public_quota_v1");
        assert.deepEqual(args, {
          p_subject: expectedSubject,
          p_action: "agent_follow",
        });
        return { data: { allowed: false, remaining: 0, reset_in: 417 }, error: null };
      },
    },
    QUOTA_ENV,
  );
  assert.deepEqual(result, { allowed: false, remaining: 0, resetIn: 417 });
});
