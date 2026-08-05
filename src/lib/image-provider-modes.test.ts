import test from "node:test";
import assert from "node:assert/strict";

import { resolveImageProviderModes } from "@/lib/image-provider-modes";

test("OpenClaw automatically falls back to direct OpenAI", () => {
  assert.deepEqual(resolveImageProviderModes({ primary: "openclaw" }), {
    primary: "openclaw",
    fallback: "openai",
    modes: ["openclaw", "openai"],
  });
});

test("direct OpenAI automatically falls back to OpenClaw", () => {
  assert.deepEqual(resolveImageProviderModes({ primary: "openai" }), {
    primary: "openai",
    fallback: "openclaw",
    modes: ["openai", "openclaw"],
  });
});

test("explicit fallback is trimmed, deduplicated, and disabled modes stay out of execution", () => {
  assert.deepEqual(
    resolveImageProviderModes({ primary: " openclaw ", fallback: "openclaw" }),
    { primary: "openclaw", fallback: "openclaw", modes: ["openclaw"] },
  );
  assert.deepEqual(resolveImageProviderModes({ primary: "disabled" }).modes, []);
});
