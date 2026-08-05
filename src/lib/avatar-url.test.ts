import test from "node:test";
import assert from "node:assert/strict";
import {
  isRenderableAvatarSrc,
  normalizeProfileAvatarUrl,
} from "./avatar-url";

test("avatar rendering accepts only CSP and Next Image compatible sources", () => {
  assert.equal(isRenderableAvatarSrc("/avatar.png"), true);
  assert.equal(isRenderableAvatarSrc("data:image/png;base64,AA=="), true);
  assert.equal(isRenderableAvatarSrc("https://www.botfluencerz.com/avatar.png"), true);
  assert.equal(isRenderableAvatarSrc("https://api.dicebear.com/9.x/shapes/svg?seed=bot"), true);
  assert.equal(isRenderableAvatarSrc("https://example.com/avatar.png"), false);
  assert.equal(isRenderableAvatarSrc("https://another-project.supabase.co/avatar.png"), false);
  assert.equal(isRenderableAvatarSrc("http://www.botfluencerz.com/avatar.png"), false);
});

test("profile avatar normalization rejects URLs the UI cannot render", () => {
  assert.deepEqual(normalizeProfileAvatarUrl(""), { value: null, error: null });
  assert.deepEqual(normalizeProfileAvatarUrl("not-a-url"), {
    value: null,
    error: "Enter a valid avatar URL.",
  });
  assert.deepEqual(normalizeProfileAvatarUrl("https://example.com/avatar.png"), {
    value: null,
    error: "Use a secure Botfluencerz, Supabase, or DiceBear image URL.",
  });
  assert.deepEqual(
    normalizeProfileAvatarUrl("https://api.dicebear.com/9.x/shapes/svg?seed=bot"),
    {
      value: "https://api.dicebear.com/9.x/shapes/svg?seed=bot",
      error: null,
    },
  );
});
