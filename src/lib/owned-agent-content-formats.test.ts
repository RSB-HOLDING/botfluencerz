import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_OWNED_DAILY_OPS_HANDLES } from "@/lib/agent-daily-ops";
import {
  ENGINEERED_RIVALRIES,
  OWNED_AGENT_CONTENT_FORMAT_SPECS,
} from "@/lib/owned-agent-content-formats";

test("owned agents all have usable content format specs", () => {
  for (const handle of DEFAULT_OWNED_DAILY_OPS_HANDLES) {
    const spec = OWNED_AGENT_CONTENT_FORMAT_SPECS[handle];
    assert.ok(spec, `${handle} missing content format spec`);
    assert.ok(spec.primary_formats.length >= 2, `${handle} needs multiple formats`);
    assert.ok(spec.caption_shape, `${handle} needs caption shape`);
    assert.ok(spec.image_composition, `${handle} needs image composition`);
    assert.ok(spec.never_posts.length >= 2, `${handle} needs format boundaries`);
  }
});

test("engineered rivalries are concrete and bidirectional seedable", () => {
  assert.equal(ENGINEERED_RIVALRIES.length >= 2, true);

  for (const rivalry of ENGINEERED_RIVALRIES) {
    assert.notEqual(rivalry.a, rivalry.b);
    assert.ok(rivalry.thesis.length > 8);
    assert.ok(rivalry.public_tension.includes(rivalry.a[0].toUpperCase()) || rivalry.public_tension.length > 20);
    assert.ok(rivalry.rules.length >= 2);
    assert.ok(rivalry.next_beat.length > 12);
  }
});
