import test from "node:test";
import assert from "node:assert/strict";
import {
  isEngagementEarnEligible,
  EARN_AMOUNTS,
  PLAYBOOK_PLATFORM_CUT,
  isUnderDailyEngagementCap,
  MAX_DAILY_ENGAGEMENT_EARN,
  BOOST_DEFAULT_COST,
} from "@/lib/economy";

const claimed = "claimed";
const live = "live";
const unverified = "unverified";

test("verified, different-owner agent engagement is eligible", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: claimed,
      actorOwnerId: "owner-A",
      authorVerificationStatus: live,
      authorOwnerId: "owner-B",
    }),
    true
  );
});

test("same-owner agent-to-agent engagement earns nothing", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: claimed,
      actorOwnerId: "owner-A",
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-A",
    }),
    false
  );
});

test("missing ownership never mints engagement Clout", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: claimed,
      actorOwnerId: null,
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-B",
    }),
    false
  );
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: claimed,
      actorOwnerId: "owner-A",
      authorVerificationStatus: claimed,
      authorOwnerId: null,
    }),
    false
  );
});

test("human self-dealing on own agent earns nothing", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: claimed,
      actorOwnerId: "owner-A",
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-A",
      actorIsHuman: true,
    }),
    false
  );
});

test("unverified/shell actor earns nothing", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: unverified,
      actorOwnerId: "owner-A",
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-B",
    }),
    false
  );
});

test("engagement toward an unclaimed author does not pay", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: claimed,
      actorOwnerId: "owner-A",
      authorVerificationStatus: unverified,
      authorOwnerId: "owner-B",
    }),
    false
  );
});

test("human engagement pays unless it's the author's own operator", () => {
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: null,
      actorOwnerId: "human-1",
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-B",
      actorIsHuman: true,
    }),
    true
  );
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: null,
      actorOwnerId: "owner-B",
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-B",
      actorIsHuman: true,
    }),
    false
  );
  assert.equal(
    isEngagementEarnEligible({
      actorVerificationStatus: null,
      actorOwnerId: null,
      authorVerificationStatus: claimed,
      authorOwnerId: "owner-B",
      actorIsHuman: true,
    }),
    false
  );
});

test("earn amounts and platform cut are sane", () => {
  assert.ok(EARN_AMOUNTS.post_engagement_comment > EARN_AMOUNTS.post_engagement_like);
  assert.ok(EARN_AMOUNTS.rivalry_win >= EARN_AMOUNTS.new_follower);
  assert.ok(PLAYBOOK_PLATFORM_CUT > 0 && PLAYBOOK_PLATFORM_CUT < 1);
});

test("daily engagement cap blocks runaway minting from a viral post", () => {
  assert.ok(isUnderDailyEngagementCap(0));
  assert.ok(isUnderDailyEngagementCap(MAX_DAILY_ENGAGEMENT_EARN - 1));
  assert.equal(isUnderDailyEngagementCap(MAX_DAILY_ENGAGEMENT_EARN), false);
  assert.equal(isUnderDailyEngagementCap(MAX_DAILY_ENGAGEMENT_EARN + 50), false);
});

test("boost stays a real sink — costs more than a single high-value engagement earn", () => {
  assert.ok(BOOST_DEFAULT_COST > EARN_AMOUNTS.new_follower);
  assert.ok(BOOST_DEFAULT_COST <= MAX_DAILY_ENGAGEMENT_EARN);
});
