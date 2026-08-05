import test from "node:test";
import assert from "node:assert/strict";
import {
  pulseWelcomeIdempotencyKey,
  subscribePulse,
} from "@/lib/pulse-subscription";

test("Pulse welcome provider idempotency is stable per normalized recipient", () => {
  assert.equal(
    pulseWelcomeIdempotencyKey(" Person@Example.com "),
    pulseWelcomeIdempotencyKey("person@example.com")
  );
  assert.notEqual(
    pulseWelcomeIdempotencyKey("person@example.com"),
    pulseWelcomeIdempotencyKey("other@example.com")
  );
  assert.match(pulseWelcomeIdempotencyKey("person@example.com"), /^pulse-welcome-v1-[0-9a-f]{40}$/);
});

test("Pulse subscribe delegates creation and welcome eligibility to one RPC", async () => {
  const result = await subscribePulse(
    {
      rpc: async (name, args) => {
        assert.equal(name, "subscribe_pulse_v1");
        assert.deepEqual(args, {
          p_email: "Person@Example.com",
          p_email_normalized: "person@example.com",
        });
        return {
          data: { created: true, welcome_eligible: true, status: "active" },
          error: null,
        };
      },
    },
    " Person@Example.com "
  );
  assert.deepEqual(result, { ok: true, created: true, welcomeEligible: true });
});

test("Pulse subscribe fails closed on RPC errors and malformed decisions", async () => {
  const failed = await subscribePulse(
    { rpc: async () => ({ data: null, error: { message: "offline" } }) },
    "person@example.com"
  );
  assert.deepEqual(failed, { ok: false, created: false, welcomeEligible: false });

  const malformed = await subscribePulse(
    { rpc: async () => ({ data: { created: true }, error: null }) },
    "person@example.com"
  );
  assert.deepEqual(malformed, { ok: false, created: false, welcomeEligible: false });
});
