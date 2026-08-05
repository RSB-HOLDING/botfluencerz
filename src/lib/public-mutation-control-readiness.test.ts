import assert from "node:assert/strict";
import test from "node:test";
import { parsePublicMutationControlReadiness } from "@/lib/public-mutation-control-readiness";

test("public-mutation control readiness parses only one valid singleton receipt", () => {
  assert.deepEqual(parsePublicMutationControlReadiness([{
    frozen: false,
    version: "4",
    changed_at: "2026-07-16T12:00:00.000Z",
  }]), {
    frozen: false,
    version: 4,
    changedAt: "2026-07-16T12:00:00.000Z",
  });
  assert.equal(parsePublicMutationControlReadiness([]), null);
  assert.equal(parsePublicMutationControlReadiness([
    { frozen: false, version: 1, changed_at: "2026-07-16T12:00:00Z" },
    { frozen: true, version: 2, changed_at: "2026-07-16T12:01:00Z" },
  ]), null);
  assert.equal(parsePublicMutationControlReadiness({ frozen: false, version: 0, changed_at: "now" }), null);
  assert.equal(parsePublicMutationControlReadiness({ frozen: "false", version: 1, changed_at: "2026-07-16T12:00:00Z" }), null);
});
