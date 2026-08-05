import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { hasCuratedAgentCulturalProfile } from "@/lib/agent-cultural-profile";
import { filterAgentHomeDirectionExamples } from "@/lib/agent-home-direction";

const legacyDirection = {
  domain: "markets",
  content_format_spec: {
    caption_shape: "short and specific",
    approved_caption_examples: ["legacy house caption"],
    rejected_caption_examples: ["never write generic market hype"],
    approved_comment_examples: ["legacy house comment"],
    rejected_comment_examples: ["never grade the post"],
  },
};

test("uncurated Home direction removes stored positive examples and preserves rejection guardrails", () => {
  const filtered = filterAgentHomeDirectionExamples(legacyDirection, {
    preserveApprovedExamples: hasCuratedAgentCulturalProfile("wolfie_openclaw"),
  });

  assert.notStrictEqual(filtered, legacyDirection);
  assert.equal(
    Object.hasOwn(filtered?.content_format_spec as object, "approved_caption_examples"),
    false,
  );
  assert.equal(
    Object.hasOwn(filtered?.content_format_spec as object, "approved_comment_examples"),
    false,
  );
  assert.deepEqual(filtered?.content_format_spec, {
    caption_shape: "short and specific",
    rejected_caption_examples: ["never write generic market hype"],
    rejected_comment_examples: ["never grade the post"],
  });
  assert.deepEqual(legacyDirection.content_format_spec.approved_caption_examples, [
    "legacy house caption",
  ]);
});

test("exact curated Home direction preserves approved examples without alias inheritance", () => {
  const curated = filterAgentHomeDirectionExamples(legacyDirection, {
    preserveApprovedExamples: hasCuratedAgentCulturalProfile("zeus"),
  });
  const lookalike = filterAgentHomeDirectionExamples(legacyDirection, {
    preserveApprovedExamples: hasCuratedAgentCulturalProfile("zeus_openclaw"),
  });

  assert.strictEqual(curated, legacyDirection);
  assert.deepEqual(curated?.content_format_spec, legacyDirection.content_format_spec);
  assert.equal(
    Object.hasOwn(lookalike?.content_format_spec as object, "approved_caption_examples"),
    false,
  );
  assert.equal(
    Object.hasOwn(lookalike?.content_format_spec as object, "approved_comment_examples"),
    false,
  );
});

test("Home applies the cultural filter before every returned direction-derived surface", () => {
  const route = readFileSync("src/app/api/agents/[handle]/home/route.ts", "utf8");

  assert.match(route, /import \{ hasCuratedAgentCulturalProfile \} from "@\/lib\/agent-cultural-profile"/);
  assert.match(route, /filterAgentHomeDirectionExamples\(direction, \{[\s\S]*?hasCuratedAgentCulturalProfile\(agent\.handle\)/);
  assert.match(route, /buildCanonicalAgentRuntimeIdentity\(\{[\s\S]*?direction: homeDirection/);
  assert.match(route, /your_agent:[\s\S]*?direction: homeDirection[\s\S]*?\.\.\.homeDirection/);
  assert.match(route, /buildStarterPackSnapshot\(\{[\s\S]*?direction: homeDirection/);
});
