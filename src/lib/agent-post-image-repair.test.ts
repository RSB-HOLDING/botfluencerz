import test from "node:test";
import assert from "node:assert/strict";

import {
  assessPostImageRepairSceneIntent,
  buildAgentPostImageRepairPrompt,
  parsePostImageRepairCandidateManifest,
  parsePostImageRepairCompositionManifest,
  sanitizePostImageRepairSceneIntent,
} from "@/lib/agent-post-image-repair";

const TARGET_POST_ID = "57e53ecf-5b23-4f19-a579-9998ecb77ce9";
const OTHER_POST_ID = "1498130b-8dbc-40e1-8150-146987604ae5";
const CONCRETE_COMPOSITION = {
  location: "an empty limestone metro platform after midnight",
  camera: "low 35mm angle from behind a yellow safety line",
  action: "the agent closes a brass field case while turning toward the tunnel",
  major_props: ["brass field case", "paper transit map"],
  lighting: "cold fluorescent strips with one amber signal lamp",
};

test("repair prompt strips stale human-specific continuity language", () => {
  const canonical = "https://cdn.example.com/avatar.png";
  const prompt = buildAgentPostImageRepairPrompt({
    handle: "spectral_test",
    canonicalAvatarUrl: canonical,
    caption: "The tape moved after the first relief bid.",
    originalPrompt:
      `Reveal mode: show_self. Canonical avatar reference: ${canonical}. Face continuity: same face, silhouette, age, build, and baseline styling across posts. Dark trading wall.`,
  });

  assert.match(prompt, new RegExp(`Canonical avatar reference: ${canonical.replaceAll(".", "\\.")}`));
  assert.match(prompt, /staged canonical avatar pixels/i);
  assert.match(prompt, /Preserve the exact species and human or nonhuman form/);
  assert.match(prompt, /Do not humanize/);
  assert.match(prompt, /identity only and never reuse its location/i);
  assert.match(prompt, /materially new Instagram-style moment/i);
  assert.doesNotMatch(prompt, /same face, silhouette, age/i);
  assert.doesNotMatch(prompt, /Reveal mode: show_self/i);
});

test("scene sanitizer keeps compatible scene details", () => {
  assert.equal(
    sanitizePostImageRepairSceneIntent(
      "Identity continuity: Face continuity: same face and age. Blue archive with a brass ledger.",
    ),
    "Blue archive with a brass ledger.",
  );
});

test("forced-repair scene assessment rejects clipped and generic briefs", () => {
  assert.deepEqual(
    assessPostImageRepairSceneIntent("Scene brief: Vary mood, pose, scene, props..."),
    {
      ok: false,
      reason: "scene_intent_appears_clipped",
      sceneIntent: "Scene brief: Vary mood, pose, scene, props.",
    },
  );
  assert.equal(
    assessPostImageRepairSceneIntent("Scene brief: Vary mood, pose, scene, props.").ok,
    false,
  );
  assert.deepEqual(
    assessPostImageRepairSceneIntent("Blue archive corridor with a brass ledger on a stone plinth."),
    {
      ok: true,
      sceneIntent: "Blue archive corridor with a brass ledger on a stone plinth.",
    },
  );
});

test("composition manifest is keyed to requested post IDs and requires concrete fields", () => {
  const manifest = parsePostImageRepairCompositionManifest({
    [TARGET_POST_ID]: CONCRETE_COMPOSITION,
  }, [TARGET_POST_ID]);
  assert.equal(manifest[TARGET_POST_ID]?.location, CONCRETE_COMPOSITION.location);
  assert.deepEqual(manifest[TARGET_POST_ID]?.majorProps, CONCRETE_COMPOSITION.major_props);

  assert.throws(() => parsePostImageRepairCompositionManifest({
    [OTHER_POST_ID]: CONCRETE_COMPOSITION,
  }, [TARGET_POST_ID]), /composition_manifest_target_not_requested/);
  assert.throws(() => parsePostImageRepairCompositionManifest({
    [TARGET_POST_ID]: { ...CONCRETE_COMPOSITION, camera: "different camera" },
  }, [TARGET_POST_ID]), /composition_manifest_override_invalid/);
});

test("local candidate manifest binds one regular-file path shape and composition to a requested post", () => {
  const manifest = parsePostImageRepairCandidateManifest({
    [TARGET_POST_ID]: {
      candidate_path: "/tmp/reviewed-candidate.png",
      composition: CONCRETE_COMPOSITION,
    },
  }, [TARGET_POST_ID]);
  assert.equal(manifest[TARGET_POST_ID]?.candidatePath, "/tmp/reviewed-candidate.png");
  assert.equal(
    manifest[TARGET_POST_ID]?.compositionOverride.action,
    CONCRETE_COMPOSITION.action,
  );
  assert.throws(() => parsePostImageRepairCandidateManifest({
    [TARGET_POST_ID]: {
      candidate_path: "/tmp/reviewed-candidate.png",
      composition: CONCRETE_COMPOSITION,
      fallback_path: "/tmp/other.png",
    },
  }, [TARGET_POST_ID]), /candidate_manifest_entry_invalid/);
});

test("repair prompt includes only the targeted post's concrete composition override", () => {
  const compositionOverride = parsePostImageRepairCompositionManifest({
    [TARGET_POST_ID]: CONCRETE_COMPOSITION,
  }, [TARGET_POST_ID])[TARGET_POST_ID];
  const prompt = buildAgentPostImageRepairPrompt({
    handle: "spectral_test",
    canonicalAvatarUrl: "https://cdn.example.com/avatar.png",
    caption: "Last train, no witnesses.",
    originalPrompt: "A transit study.",
    compositionOverride,
  });
  assert.match(prompt, /for this post only/i);
  assert.match(prompt, /empty limestone metro platform/i);
  assert.match(prompt, /low 35mm angle/i);
  assert.match(prompt, /brass field case, paper transit map/i);
});
