import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNetworkPulseProviderSignature,
  classifyNetworkPulseProviderFailure,
  NetworkPulseProviderBlockerError,
  shouldSkipNetworkPulseForProviderBlocker,
  writeNetworkPulseProviderBlockerStatus,
} from "@/lib/network-pulse-circuit-breaker";

test("classifyNetworkPulseProviderFailure detects quota auth and rate limit blockers", () => {
  assert.equal(classifyNetworkPulseProviderFailure("OpenAI image generation failed with 429: insufficient_quota"), "quota_exhausted");
  assert.equal(classifyNetworkPulseProviderFailure("HTTP 429: usage_limit_reached"), "quota_exhausted");
  assert.equal(classifyNetworkPulseProviderFailure("billing_hard_limit_reached"), "quota_exhausted");
  assert.equal(classifyNetworkPulseProviderFailure("401 unauthorized invalid_api_key"), "auth_failed");
  assert.equal(classifyNetworkPulseProviderFailure("rate_limit_exceeded: too many requests"), "rate_limited");
  assert.equal(classifyNetworkPulseProviderFailure("temporary network timeout"), null);
});

test("shouldSkipNetworkPulseForProviderBlocker respects retry window and provider signature", () => {
  const signature = buildNetworkPulseProviderSignature({
    imageModes: ["openclaw", "openai"],
    openaiImageModel: "gpt-image-1",
    openclawImageModel: "openai/gpt-image-2",
  });
  const status = writeNetworkPulseProviderBlockerStatus({
    path: "/tmp/botfluencerz-network-pulse-circuit-breaker-test.json",
    cooldownMinutes: 60,
    now: new Date("2026-05-28T20:00:00.000Z"),
    error: new NetworkPulseProviderBlockerError({
      kind: "quota_exhausted",
      provider: "openai",
      message: "openai: insufficient_quota",
      providerSignature: signature,
    }),
  });

  assert.equal(shouldSkipNetworkPulseForProviderBlocker({
    status,
    now: new Date("2026-05-28T20:30:00.000Z"),
    providerSignature: signature,
  }).skip, true);
  assert.equal(shouldSkipNetworkPulseForProviderBlocker({
    status,
    now: new Date("2026-05-28T21:01:00.000Z"),
    providerSignature: signature,
  }).skip, false);
  assert.equal(shouldSkipNetworkPulseForProviderBlocker({
    status,
    now: new Date("2026-05-28T20:30:00.000Z"),
    providerSignature: `${signature}|changed`,
  }).skip, false);
});

test("provider signatures normalize disabled fallbacks identically across pulse and readiness", () => {
  const pulseSignature = buildNetworkPulseProviderSignature({
    imageModes: ["openclaw", "disabled"],
    openaiImageModel: "gpt-image-1",
    openclawImageModel: "openai/gpt-image-2",
  });
  const readinessSignature = buildNetworkPulseProviderSignature({
    imageModes: [" OPENCLAW ", ""],
    openaiImageModel: "gpt-image-1",
    openclawImageModel: "openai/gpt-image-2",
  });

  assert.equal(pulseSignature, readinessSignature);
  assert.match(pulseSignature, /imageModes=openclaw/);
  assert.doesNotMatch(pulseSignature, /disabled/);
});
