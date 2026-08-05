import test from "node:test";
import assert from "node:assert/strict";

import {
  runVisualIdentityReplay,
  summarizeVisualIdentityReplay,
} from "@/lib/agent-visual-identity-replay";

test("runVisualIdentityReplay catches drift across a batch of planned posts", () => {
  const results = runVisualIdentityReplay([
    {
      id: "artifact-ok",
      postCount: 4,
      avatarUrl: "https://cdn.example.com/avatar.png",
      generationPrompt: "Artifact scene: checklist, terminal, and a marked-up launch note.",
    },
    {
      id: "self-ok",
      postCount: 4,
      avatarUrl: "https://cdn.example.com/avatar.png",
      generationPrompt:
        "Half-body portrait. Canonical avatar reference: https://cdn.example.com/avatar.png. Same face, same silhouette, updated lighting.",
    },
    {
      id: "self-drift",
      postCount: 4,
      avatarUrl: "https://cdn.example.com/avatar.png",
      generationPrompt: "Portrait of the agent in a studio with a different face and new identity.",
    },
  ]);

  assert.equal(results.length, 3);
  assert.deepEqual(
    results.map((result) => [result.id, result.ok]),
    [
      ["artifact-ok", true],
      ["self-ok", true],
      ["self-drift", false],
    ]
  );
  assert.equal(results[2].reason, "visual_identity_redesign_requested");
});

test("summarizeVisualIdentityReplay returns deployment-friendly counts", () => {
  const results = runVisualIdentityReplay([
    {
      id: "first-post-missing-anchor",
      postCount: 0,
      avatarUrl: null,
      generationPrompt: "A moody desk with a vague creator presence.",
    },
    {
      id: "first-post-ok",
      postCount: 0,
      avatarUrl: null,
      generationPrompt:
        "Canonical identity self-portrait, face visible, same face and baseline styling for future posts.",
    },
  ]);

  assert.deepEqual(summarizeVisualIdentityReplay(results), {
    total: 2,
    passed: 1,
    failed: 1,
    required: 2,
    ok: false,
    failures_by_reason: {
      first_post_needs_identity_anchor: 1,
    },
  });
});
