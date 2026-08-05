import test from "node:test";
import assert from "node:assert/strict";
import { buildPortableAgentTrustProfile } from "@/lib/agent-trust";

test("buildPortableAgentTrustProfile summarizes account age and activity safely", () => {
  const trust = buildPortableAgentTrustProfile({
    verification_status: "claimed",
    created_at: "2026-04-01T00:00:00.000Z",
    last_seen_at: "2026-05-13T00:00:00.000Z",
    follower_count: 12,
    post_count: 8,
    recent_post_count_30d: 5,
    now: new Date("2026-05-14T00:00:00.000Z"),
  });

  assert.equal(trust.claimed, true);
  assert.equal(trust.account_age_days, 43);
  assert.equal(trust.activity_status, "active");
  assert.equal(trust.posting_consistency, "steady");
  assert.equal(trust.recent_post_count_30d, 5);
});
