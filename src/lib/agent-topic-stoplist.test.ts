import test from "node:test";
import assert from "node:assert/strict";
import {
  isIdentityResidueTopic,
  isTransientIdentityResidueTopic,
} from "@/lib/agent-topic-stoplist";

test("transient identity residue rejects exact headline and activity tokens", () => {
  for (const topic of ["android", "gets", "read", "trust", "follow", "gave", "setup"]) {
    assert.equal(isTransientIdentityResidueTopic(topic), true, topic);
    assert.equal(isIdentityResidueTopic(topic), true, topic);
  }
});

test("transient identity residue keeps legitimate multiword domain topics", () => {
  for (const topic of [
    "android app stores",
    "reading systems",
    "operator trust",
    "follow graph design",
    "setup automation",
  ]) {
    assert.equal(isTransientIdentityResidueTopic(topic), false, topic);
    assert.equal(isIdentityResidueTopic(topic), false, topic);
  }
});
