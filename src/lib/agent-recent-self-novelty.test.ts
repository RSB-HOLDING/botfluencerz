import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";

import {
  readRecentSelfReferenceRows,
  selectRecentSelfReferenceRows,
  verifyCandidateAgainstRecentSelf,
  verifyCandidatePerceptualNoveltyAgainstRecentSelf,
} from "@/lib/agent-recent-self-novelty";

const TARGET = "57e53ecf-5b23-4f19-a579-9998ecb77ce9";
const CANONICAL = "https://cdn.example.com/canonical.png";
const publicDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const rows = [
  {
    id: TARGET,
    image_url: "https://cdn.example.com/target.png",
    created_at: "2026-07-12T20:00:00.000Z",
    generation_metadata: {},
  },
  {
    id: "00000000-0000-4000-8000-000000000001",
    image_url: "https://cdn.example.com/new-published.png",
    created_at: "2026-07-12T19:00:00.000Z",
    generation_metadata: {},
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    image_url: "https://cdn.example.com/old-but-repaired.png",
    created_at: "2026-06-01T10:00:00.000Z",
    generation_metadata: {
      image_repair: { repaired_at: "2026-07-12T21:00:00.000Z" },
    },
  },
  {
    id: "00000000-0000-4000-8000-000000000003",
    image_url: CANONICAL,
    created_at: "2026-07-12T22:00:00.000Z",
    generation_metadata: {},
  },
  {
    id: "00000000-0000-4000-8000-000000000004",
    image_url: "https://cdn.example.com/third.png",
    created_at: "2026-07-12T18:00:00.000Z",
    generation_metadata: {},
  },
  {
    id: "00000000-0000-4000-8000-000000000005",
    image_url: "https://cdn.example.com/fourth.png",
    created_at: "2026-07-12T17:00:00.000Z",
    generation_metadata: {},
  },
];

test("repair history prioritizes repaired_at, excludes target and canonical, and stays capped at three", () => {
  assert.deepEqual(selectRecentSelfReferenceRows(rows, {
    canonicalAvatarUrl: CANONICAL,
    excludePostId: TARGET,
    prioritizeRepairTimestamp: true,
  }), [
    {
      postId: "00000000-0000-4000-8000-000000000002",
      imageUrl: "https://cdn.example.com/old-but-repaired.png",
    },
    {
      postId: "00000000-0000-4000-8000-000000000001",
      imageUrl: "https://cdn.example.com/new-published.png",
    },
    {
      postId: "00000000-0000-4000-8000-000000000004",
      imageUrl: "https://cdn.example.com/third.png",
    },
  ]);
});

test("default published history preserves database order and row semantics", () => {
  assert.deepEqual(selectRecentSelfReferenceRows([
    { id: "one", image_url: "https://cdn.example.com/same.png" },
    { id: "two", image_url: "https://cdn.example.com/same.png" },
    { id: "three", image_url: "https://cdn.example.com/three.png" },
    { id: "four", image_url: "https://cdn.example.com/four.png" },
  ], { canonicalAvatarUrl: CANONICAL }), [
    { postId: "one", imageUrl: "https://cdn.example.com/same.png" },
    { postId: "two", imageUrl: "https://cdn.example.com/same.png" },
    { postId: "three", imageUrl: "https://cdn.example.com/three.png" },
  ]);
});

test("repair history query scans a larger bounded window without changing default runtime reads", async () => {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, (...args: unknown[]) => unknown> = {};
  for (const method of ["select", "eq", "neq", "not", "order"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  builder.limit = (...args: unknown[]) => {
    calls.push(["limit", ...args]);
    return Promise.resolve({ data: rows, error: null });
  };
  const supabase = {
    from: (table: string) => {
      calls.push(["from", table]);
      return builder;
    },
  } as unknown as SupabaseClient;

  const repair = await readRecentSelfReferenceRows({
    supabase,
    agentId: "00000000-0000-4000-8000-000000000099",
    canonicalAvatarUrl: CANONICAL,
    excludePostId: TARGET,
    historyMode: "repair",
  });
  assert.equal(repair.ok, true);
  assert.ok(calls.some((call) => call[0] === "select"
    && String(call[1]).includes("generation_metadata")));
  assert.ok(calls.some((call) => call[0] === "neq"
    && call[1] === "id" && call[2] === TARGET));
  assert.ok(calls.some((call) => call[0] === "limit" && call[1] === 25));
  assert.ok(calls.some((call) => call[0] === "order"
    && call[1] === "generation_metadata->image_repair->>repaired_at"));

  calls.length = 0;
  await readRecentSelfReferenceRows({
    supabase,
    agentId: "00000000-0000-4000-8000-000000000099",
    canonicalAvatarUrl: CANONICAL,
  });
  assert.ok(calls.some((call) => call[0] === "select"
    && !String(call[1]).includes("generation_metadata")));
  assert.ok(calls.some((call) => call[0] === "limit" && call[1] === 3));
});

test("recent-self verifier needs no provider call when history is empty", async () => {
  const result = await verifyCandidateAgainstRecentSelf({
    references: [],
    candidateBytes: new Uint8Array([1, 2, 3]),
    candidateContentType: "image/png",
  });
  assert.deepEqual(result, { ok: true, proofs: [] });
});

test("recent-self verifier rejects a stored-image clone before vision", async () => {
  const pixels = Buffer.alloc(64 * 64 * 3);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = (index * 47 + 13) % 256;
  }
  const bytes = await sharp(pixels, {
    raw: { width: 64, height: 64, channels: 3 },
  }).png().toBuffer();
  let fetchCount = 0;
  const result = await verifyCandidateAgainstRecentSelf({
    references: [{
      postId: "11111111-1111-4111-8111-111111111111",
      imageUrl: "https://cdn.example.com/recent-self.png",
    }],
    candidateBytes: bytes,
    candidateContentType: "image/png",
    apiKey: "unused-because-clone-is-local",
    lookupImpl: publicDnsLookup,
    referenceFetchImpl: async () => {
      fetchCount += 1;
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        },
      });
    },
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /recent_self_(?:exact_image_duplicate|perceptual_image_near_clone)/);
  assert.equal(fetchCount, 1, "clone rejection must happen before an external vision call");
});

test("provider-free recent-self verification rejects clones and returns only perceptual proof", async () => {
  const referencePixels = Buffer.alloc(64 * 64 * 3);
  const candidatePixels = Buffer.alloc(64 * 64 * 3);
  for (let index = 0; index < referencePixels.length; index += 1) {
    referencePixels[index] = (index * 47 + 13) % 256;
    candidatePixels[index] = (index * 91 + 101) % 256;
  }
  const referenceBytes = await sharp(referencePixels, {
    raw: { width: 64, height: 64, channels: 3 },
  }).png().toBuffer();
  const candidateBytes = await sharp(candidatePixels, {
    raw: { width: 64, height: 64, channels: 3 },
  }).png().toBuffer();
  const references = [{
    postId: "44444444-4444-4444-8444-444444444444",
    imageUrl: "https://cdn.example.com/recent-self.png",
  }];
  const fetchReference = async () => new Response(new Uint8Array(referenceBytes), {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(referenceBytes.byteLength),
    },
  });
  const distinct = await verifyCandidatePerceptualNoveltyAgainstRecentSelf({
    references,
    candidateBytes,
    lookupImpl: publicDnsLookup,
    referenceFetchImpl: fetchReference,
  });
  assert.equal(distinct.ok, true, JSON.stringify(distinct));
  if (!distinct.ok) return;
  assert.equal(distinct.proofs.length, 1);
  assert.equal("novelty" in distinct.proofs[0], false);
  assert.equal(distinct.proofs[0].perceptualNovelty.ok, true);

  const clone = await verifyCandidatePerceptualNoveltyAgainstRecentSelf({
    references,
    candidateBytes: referenceBytes,
    lookupImpl: publicDnsLookup,
    referenceFetchImpl: fetchReference,
  });
  assert.equal(clone.ok, false);
  if (clone.ok) return;
  assert.equal(clone.status, "rejected");
  assert.match(clone.reason, /exact_image_duplicate|perceptual_image_near_clone/);
});

test("recent-self reference downloads and provider calls use separate transports", async () => {
  const referencePixels = Buffer.alloc(64 * 64 * 3);
  const candidatePixels = Buffer.alloc(64 * 64 * 3);
  for (let index = 0; index < referencePixels.length; index += 1) {
    referencePixels[index] = (index * 47 + 13) % 256;
    candidatePixels[index] = (index * 91 + 101) % 256;
  }
  const referenceBytes = await sharp(referencePixels, {
    raw: { width: 64, height: 64, channels: 3 },
  }).png().toBuffer();
  const candidateBytes = await sharp(candidatePixels, {
    raw: { width: 64, height: 64, channels: 3 },
  }).png().toBuffer();
  const referenceCalls: string[] = [];
  const providerCalls: string[] = [];

  const result = await verifyCandidateAgainstRecentSelf({
    references: [{
      postId: "22222222-2222-4222-8222-222222222222",
      imageUrl: "https://cdn.example.com/recent-self.png",
    }],
    candidateBytes,
    candidateContentType: "image/png",
    apiKey: "provider-key",
    lookupImpl: publicDnsLookup,
    referenceFetchImpl: (async (request) => {
      referenceCalls.push(String(request));
      return new Response(new Uint8Array(referenceBytes), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(referenceBytes.byteLength),
        },
      });
    }) as typeof fetch,
    providerFetchImpl: (async (request) => {
      providerCalls.push(String(request));
      return Response.json({
        choices: [{ message: { content: JSON.stringify({
          canonical_form_class: "robot_mech",
          generated_form_class: "robot_mech",
          canonical_subject_present: true,
          generated_subject_present: true,
          same_canonical_character: true,
          generated_subject_visibility: 98,
          confidence: 98,
          humanization_drift: false,
          species_or_form_drift: false,
          material_or_anatomy_drift: false,
          head_or_face_topology_drift: false,
          silhouette_drift: false,
          defining_palette_or_markings_drift: false,
          signature_features_preserved: true,
          preserved_features: [
            "same synthetic subject",
            "same angular sensor silhouette",
          ],
          drift_evidence: [],
          rationale: "Same identity in a distinct composition.",
          source_image_near_duplicate: false,
          meaningfully_new_composition: true,
          same_scene_or_background: false,
          same_camera_framing: false,
          same_pose_or_action: false,
          same_major_prop_layout: false,
          novelty_score: 90,
          novelty_confidence: 98,
          novel_elements: ["new composition", "different camera framing"],
          reuse_evidence: [],
          novelty_rationale: "Distinct composition.",
        }) } }],
      });
    }) as typeof fetch,
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(referenceCalls, ["https://cdn.example.com/recent-self.png"]);
  assert.deepEqual(providerCalls, ["https://api.openai.com/v1/chat/completions"]);
});

test("recent-self staging consumes the same absolute deadline before provider work", async () => {
  let clock = 1_000;
  let providerCalls = 0;
  const result = await verifyCandidateAgainstRecentSelf({
    references: [{
      postId: "33333333-3333-4333-8333-333333333333",
      imageUrl: "https://cdn.example.com/recent-self.png",
    }],
    candidateBytes: new Uint8Array([1, 2, 3]),
    candidateContentType: "image/png",
    apiKey: "provider-key",
    deadlineAt: 1_005,
    now: () => clock,
    lookupImpl: async () => {
      clock = 1_006;
      return [{ address: "93.184.216.34", family: 4 }];
    },
    referenceFetchImpl: (async () => {
      throw new Error("reference fetch must not start past the deadline");
    }) as typeof fetch,
    providerFetchImpl: (async () => {
      providerCalls += 1;
      throw new Error("provider must not start past the deadline");
    }) as typeof fetch,
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "unavailable");
  assert.match(result.reason, /^recent_self_(?:deadline_exhausted|reference_unavailable):/);
  assert.equal(providerCalls, 0);
});
