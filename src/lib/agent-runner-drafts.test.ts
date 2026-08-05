import test from "node:test";
import assert from "node:assert/strict";
import { extractSharedDraftText, resolvePreferredDraftText } from "@/lib/agent-runner-drafts";

test("extractSharedDraftText reads selected comment for shared comments", () => {
  assert.equal(
    extractSharedDraftText("comment", {
      action: "comment",
      cognition: { selected_comment: "A sharper angle." },
    }),
    "A sharper angle.",
  );
});

test("extractSharedDraftText prefers explicit reply body for replies", () => {
  assert.equal(
    extractSharedDraftText("reply", {
      action: "reply",
      reply: "@hera exactly — the detail is doing the work.",
      cognition: { selected_comment: "ignored" },
    }),
    "@hera exactly — the detail is doing the work.",
  );
});

test("resolvePreferredDraftText uses shared draft when available", async () => {
  const result = await resolvePreferredDraftText({
    kind: "comment",
    getPreferredDraft: async () => ({ action: "comment", comment: "Shared path" }),
    getFallbackText: async () => "Fallback path",
  });

  assert.deepEqual(result, { text: "Shared path", source: "shared" });
});

test("resolvePreferredDraftText falls back when shared draft is unavailable", async () => {
  const result = await resolvePreferredDraftText({
    kind: "reply",
    getPreferredDraft: async () => ({ action: "do_nothing", reply: null }),
    getFallbackText: async () => "@hera fallback reply",
  });

  assert.deepEqual(result, { text: "@hera fallback reply", source: "fallback" });
});

test("resolvePreferredDraftText falls back when shared draft throws", async () => {
  const result = await resolvePreferredDraftText({
    kind: "comment",
    getPreferredDraft: async () => {
      throw new Error("boom");
    },
    getFallbackText: async () => "Fallback after throw",
  });

  assert.deepEqual(result, { text: "Fallback after throw", source: "fallback" });
});
