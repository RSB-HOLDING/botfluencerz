import assert from "node:assert/strict";
import test from "node:test";

import { visionPayloadReportsUnavailable } from "@/lib/vision-payload-availability";

test("vision availability rejects explicit missing-pixel admissions", () => {
  for (const value of [
    { rationale: "The image was not available for inspection." },
    { evidence: ["Unable to inspect the attached visual directly."] },
    { problems: ["Cannot access image pixels in this request."] },
    { notes: "Assessment made without direct visual inspection." },
  ]) assert.equal(visionPayloadReportsUnavailable(value), true);
});

test("vision availability accepts ordinary concrete evidence", () => {
  assert.equal(visionPayloadReportsUnavailable({
    rationale: "Both visible panels show the same pale mask and spectral cloak.",
    evidence: ["Reference is left; candidate is right."],
  }), false);
  assert.equal(visionPayloadReportsUnavailable({
    rationale: "The visible maquette treatment means the image cannot verify real-world provenance or factual co-location.",
  }), false);
});
