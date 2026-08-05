import assert from "node:assert/strict";
import test from "node:test";

import {
  imageBytesSha256,
  normalizeImageSha256,
} from "@/lib/image-byte-digest";

test("image byte digests bind the exact byte sequence", () => {
  assert.equal(
    imageBytesSha256(Buffer.from("stored-image-a")),
    "aea363aae613fff0c358633ed2a4adbce8b91d010c44bfcb401189143826a0fd",
  );
  assert.notEqual(
    imageBytesSha256(Buffer.from("stored-image-a")),
    imageBytesSha256(Buffer.from("stored-image-b")),
  );
});

test("only canonical SHA-256 hex digests normalize", () => {
  const digest = "AB".repeat(32);
  assert.equal(normalizeImageSha256(` ${digest} `), digest.toLowerCase());
  assert.equal(normalizeImageSha256("a".repeat(63)), null);
  assert.equal(normalizeImageSha256("g".repeat(64)), null);
  assert.equal(normalizeImageSha256(null), null);
});
