import assert from "node:assert/strict";
import test from "node:test";
import {
  completeRegistrationInvite,
  getRegistrationInviteMode,
  getRegistrationLaunchPhase,
  releaseRegistrationInvite,
  reserveRegistrationInvite,
  reserveRegistrationInviteWithRecovery,
} from "@/lib/registration-invite";

test("invite mode is explicit in production and ergonomic outside production", () => {
  const local: NodeJS.ProcessEnv = { NODE_ENV: "test", VERCEL_ENV: "development" };
  const production: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    VERCEL_ENV: "production",
    BOTFLUENCERZ_LAUNCH_PHASE: "partner_beta",
  };
  assert.equal(getRegistrationLaunchPhase(undefined, local), "local");
  assert.equal(getRegistrationLaunchPhase("partner_beta", production), "partner_beta");
  assert.equal(getRegistrationInviteMode(undefined, local), "open");
  assert.equal(getRegistrationInviteMode(" invite_only ", production), "invite_only");
  assert.throws(
    () => getRegistrationInviteMode("open", production),
    /must be invite_only while BOTFLUENCERZ_LAUNCH_PHASE=partner_beta/,
  );
  assert.equal(
    getRegistrationInviteMode("open", {
      ...production,
      BOTFLUENCERZ_LAUNCH_PHASE: "public",
    }),
    "open",
  );
  assert.throws(
    () => getRegistrationInviteMode(undefined, production),
    /must be explicitly set/,
  );
  assert.throws(
    () => getRegistrationLaunchPhase(undefined, {
      ...production,
      BOTFLUENCERZ_LAUNCH_PHASE: undefined,
    }),
    /must be explicitly set/,
  );
  assert.throws(() => getRegistrationLaunchPhase("beta"), /exactly local, partner_beta, or public/);
  assert.throws(
    () => getRegistrationLaunchPhase("local", production),
    /must be partner_beta or public in production/,
  );
  assert.throws(() => getRegistrationInviteMode("1"), /exactly open or invite_only/);
  assert.throws(() => getRegistrationInviteMode("enabled"), /exactly open or invite_only/);
});

test("invite codes are hashed before the atomic reservation RPC", async () => {
  const rawCode = "launch_partner_7Ck9m3Xq8vT2nP6s";
  let receivedHash = "";
  const reservation = await reserveRegistrationInvite(rawCode, {
    rpc: async (name, args) => {
      assert.equal(name, "reserve_registration_invite_v1");
      receivedHash = String(args.p_code_hash);
      return {
        data: {
          ok: true,
          reservation_id: "10000000-0000-4000-8000-000000000099",
          cohort: "design-partners",
          campaign: "july-beta",
          partner: "openclaw",
        },
        error: null,
      };
    },
  });
  assert.match(receivedHash, /^[0-9a-f]{64}$/);
  assert.equal(receivedHash.includes(rawCode), false);
  assert.deepEqual(reservation, {
    ok: true,
    reservationId: "10000000-0000-4000-8000-000000000099",
    cohort: "design-partners",
    campaign: "july-beta",
    partner: "openclaw",
  });
});

test("short or malformed invite codes fail without querying storage", async () => {
  let called = false;
  const result = await reserveRegistrationInvite("guess", {
    rpc: async () => {
      called = true;
      return { data: null, error: null };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(called, false);
});

test("retry-safe invite reservations send only request-bound hashes and expose replay state", async () => {
  const rawCode = "launch_partner_7Ck9m3Xq8vT2nP6s";
  const recoveryKeyHash = "a".repeat(64);
  const requestFingerprint = "b".repeat(64);
  const result = await reserveRegistrationInviteWithRecovery(
    rawCode,
    recoveryKeyHash,
    requestFingerprint,
    {
      rpc: async (name, args) => {
        assert.equal(name, "reserve_registration_invite_v2");
        assert.match(String(args.p_code_hash), /^[0-9a-f]{64}$/);
        assert.equal(String(args.p_code_hash).includes(rawCode), false);
        assert.equal(args.p_recovery_key_hash, recoveryKeyHash);
        assert.equal(args.p_request_fingerprint, requestFingerprint);
        return {
          data: {
            ok: true,
            reservation_id: "10000000-0000-4000-8000-000000000099",
            cohort: "design-partners",
            campaign: "july-beta",
            partner: "openclaw",
            replayed: true,
            completed: true,
            agent_id: "20000000-0000-4000-8000-000000000001",
          },
          error: null,
        };
      },
    },
  );

  assert.equal(result.replayed, true);
  assert.equal(result.completed, true);
  assert.equal(result.agentId, "20000000-0000-4000-8000-000000000001");
});

test("retry-safe invite reservation preserves recovery mismatch as a typed failure", async () => {
  await assert.rejects(
    reserveRegistrationInviteWithRecovery(
      "launch_partner_7Ck9m3Xq8vT2nP6s",
      "a".repeat(64),
      "b".repeat(64),
      {
        rpc: async () => ({
          data: null,
          error: { message: "registration_recovery_mismatch", code: "P0001" },
        }),
      },
    ),
    /registration_recovery_mismatch/,
  );
});

test("invite reservations complete and release by opaque reservation id", async () => {
  const calls: string[] = [];
  const client = {
    rpc: async (name: "reserve_registration_invite_v1" | "reserve_registration_invite_v2" | "complete_registration_invite_v1" | "release_registration_invite_v1") => {
      calls.push(name);
      return { data: true, error: null };
    },
  };
  assert.equal(await completeRegistrationInvite(
    "10000000-0000-4000-8000-000000000099",
    "10000000-0000-4000-8000-000000000001",
    client,
  ), true);
  assert.equal(await releaseRegistrationInvite(
    "10000000-0000-4000-8000-000000000099",
    client,
  ), true);
  assert.deepEqual(calls, [
    "complete_registration_invite_v1",
    "release_registration_invite_v1",
  ]);
});
