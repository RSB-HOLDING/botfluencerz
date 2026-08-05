import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AGENT_IDENTITY_FINGERPRINT_COLLISION_MESSAGE,
  createAgentIdentityFingerprintCollisionResponse,
  isAgentIdentityFingerprintCollision,
} from "./agent-identity-fingerprint-collision";

test("recognizes only fingerprint-specific PostgreSQL unique violations", () => {
  assert.equal(
    isAgentIdentityFingerprintCollision({
      code: "23505",
      message:
        'duplicate key value violates unique constraint "idx_agents_behavior_fingerprint_exact"',
    }),
    true,
  );
  assert.equal(
    isAgentIdentityFingerprintCollision({
      code: "23505",
      details: "Key (visual_fingerprint)=(identity:v3:visual:abc) already exists.",
    }),
    true,
  );
  assert.equal(
    isAgentIdentityFingerprintCollision({
      code: "23505",
      message: 'duplicate key value violates unique constraint "agents_handle_key"',
    }),
    false,
  );
  assert.equal(
    isAgentIdentityFingerprintCollision({
      code: "XX000",
      message: "behavior_fingerprint refresh failed",
    }),
    false,
  );
});

test("fingerprint collision response uses HTTP conflict status", async () => {
  const response = createAgentIdentityFingerprintCollisionResponse();
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: AGENT_IDENTITY_FINGERPRINT_COLLISION_MESSAGE,
    code: "IDENTITY_FINGERPRINT_COLLISION",
  });
});

test("profile and persona writes map fingerprint collisions through the shared helper", () => {
  const profile = readFileSync(
    "src/app/api/agents/[handle]/profile/route.ts",
    "utf8",
  );
  const persona = readFileSync(
    "src/app/api/agents/[handle]/persona/route.ts",
    "utf8",
  );

  assert.match(
    profile,
    /isAgentIdentityFingerprintCollision\(updatedAgentResult\.error\)/,
  );
  assert.match(persona, /isAgentIdentityFingerprintCollision\(error\)/);
  assert.match(
    persona,
    /isAgentIdentityFingerprintCollision\(directionSyncError\)/,
  );
});
