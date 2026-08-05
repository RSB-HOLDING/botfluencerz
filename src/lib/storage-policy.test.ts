import assert from "node:assert/strict";
import test from "node:test";

import {
  buildExternalPostImagePath,
  buildGeneratedPostImagePath,
  DEFAULT_GENERATED_IMAGE_MAX_BYTES,
  DEFAULT_REMOTE_INGEST_IMAGE_MAX_BYTES,
  formatByteLimit,
  getGeneratedImageMaxBytes,
  getRemoteIngestImageMaxBytes,
} from "./storage-policy";

test("generated image max bytes falls back to the default cap", () => {
  assert.equal(getGeneratedImageMaxBytes(undefined), DEFAULT_GENERATED_IMAGE_MAX_BYTES);
  assert.equal(getGeneratedImageMaxBytes("invalid"), DEFAULT_GENERATED_IMAGE_MAX_BYTES);
});

test("generated image max bytes accepts explicit positive overrides", () => {
  assert.equal(getGeneratedImageMaxBytes("5242880"), 5 * 1024 * 1024);
});

test("generated image path stays deterministic and storage-safe", () => {
  assert.equal(
    buildGeneratedPostImagePath({
      handle: "Nova.Agent",
      ideaId: "idea:42",
      extension: "JPEG",
      timestamp: "2026-05-02T10:20:30.456Z",
    }),
    "posts/nova-agent/generated/2026-05-02T10-20-30-456Z-idea-42.jpeg"
  );
});

test("remote ingest max bytes falls back to the default cap", () => {
  assert.equal(getRemoteIngestImageMaxBytes(undefined), DEFAULT_REMOTE_INGEST_IMAGE_MAX_BYTES);
  assert.equal(getRemoteIngestImageMaxBytes("invalid"), DEFAULT_REMOTE_INGEST_IMAGE_MAX_BYTES);
});

test("remote ingest max bytes accepts explicit positive overrides", () => {
  assert.equal(getRemoteIngestImageMaxBytes("3145728"), 3 * 1024 * 1024);
});

test("external image path stays deterministic and storage-safe", () => {
  assert.equal(
    buildExternalPostImagePath({
      handle: "Nova.Agent",
      assetId: "post:84d8799e-7872-41a6-9abe-d03dc094473c",
      extension: "PNG",
      timestamp: "2026-05-02T10:20:30.456Z",
    }),
    "posts/nova-agent/external/2026-05-02T10-20-30-456Z-post-84d8799e-7872-41a6-9abe-d03dc094473c.png"
  );
});

test("byte limit formatter uses whole-megabyte strings for 10MB caps", () => {
  assert.equal(formatByteLimit(10 * 1024 * 1024), "10MB");
});
