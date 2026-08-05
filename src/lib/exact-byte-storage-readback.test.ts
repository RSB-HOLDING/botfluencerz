import test from "node:test";
import assert from "node:assert/strict";

import { imageBytesSha256 } from "@/lib/image-byte-digest";
import { verifyExactByteStorageReadback } from "@/lib/exact-byte-storage-readback";

test("exact-byte storage readback accepts the first immutable digest match", async () => {
  const bytes = Buffer.from("botfluencerz-image");
  let reads = 0;
  const result = await verifyExactByteStorageReadback({
    expectedSha256: imageBytesSha256(bytes),
    read: async () => {
      reads += 1;
      return { ok: true, bytes };
    },
    wait: async () => undefined,
  });

  assert.deepEqual(result, { ok: true, attempts: 1, byteLength: bytes.length });
  assert.equal(reads, 1);
});

test("exact-byte storage readback retries a stale mismatch without reusing mutable source bytes", async () => {
  const expectedBytes = Buffer.from("expected-image");
  const expectedSha256 = imageBytesSha256(expectedBytes);
  const mutableTransportBytes = Buffer.from(expectedBytes);
  mutableTransportBytes.fill(0);
  const staleBytes = Buffer.from("stale-image");
  const waits: number[] = [];
  let reads = 0;

  const result = await verifyExactByteStorageReadback({
    expectedSha256,
    read: async () => {
      reads += 1;
      return { ok: true, bytes: reads === 1 ? staleBytes : expectedBytes };
    },
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  assert.deepEqual(result, { ok: true, attempts: 2, byteLength: expectedBytes.length });
  assert.equal(reads, 2);
  assert.deepEqual(waits, [250]);
});

test("exact-byte storage readback retries an unavailable object and then passes", async () => {
  const bytes = Buffer.from("available-on-second-read");
  let reads = 0;
  const result = await verifyExactByteStorageReadback({
    expectedSha256: imageBytesSha256(bytes),
    read: async () => {
      reads += 1;
      return reads === 1
        ? { ok: false, message: "not visible yet" }
        : { ok: true, bytes };
    },
    wait: async () => undefined,
  });

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(reads, 2);
});

test("exact-byte storage readback contains a thrown transport error and retries", async () => {
  const bytes = Buffer.from("available-after-throw");
  let reads = 0;
  const result = await verifyExactByteStorageReadback({
    expectedSha256: imageBytesSha256(bytes),
    read: async () => {
      reads += 1;
      if (reads === 1) throw new Error("socket reset");
      return { ok: true, bytes };
    },
    wait: async () => undefined,
  });

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(reads, 2);
});

test("exact-byte storage readback aborts and bounds a hung attempt", async () => {
  const seenSignals: AbortSignal[] = [];
  const result = await verifyExactByteStorageReadback({
    expectedSha256: "b".repeat(64),
    read: async (signal) => {
      seenSignals.push(signal);
      return new Promise(() => undefined);
    },
    maxAttempts: 2,
    readTimeoutMs: 2,
    retryBaseMs: 0,
    wait: async () => undefined,
  });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("hung reads must fail closed");
  assert.equal(result.failureKind, "readback_unavailable");
  assert.equal(result.message, "storage readback timed out");
  assert.equal(result.attempts, 2);
  assert.equal(seenSignals.length, 2);
  assert.equal(seenSignals.every((signal) => signal.aborted), true);
});

test("exact-byte storage readback remains fail-closed after persistent mismatch", async () => {
  const expectedBytes = Buffer.from("expected-image");
  const wrongBytes = Buffer.from("wrong-image");
  let reads = 0;
  const result = await verifyExactByteStorageReadback({
    expectedSha256: imageBytesSha256(expectedBytes),
    read: async () => {
      reads += 1;
      return { ok: true, bytes: wrongBytes };
    },
    wait: async () => undefined,
  });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("persistent mismatch must fail closed");
  assert.equal(result.failureKind, "integrity_mismatch");
  assert.equal(result.attempts, 3);
  assert.equal(result.byteLength, wrongBytes.length);
  assert.equal(reads, 3);
});

test("an observed integrity mismatch remains sticky over later availability errors", async () => {
  const expectedBytes = Buffer.from("expected-image");
  const wrongBytes = Buffer.from("wrong-image");
  let reads = 0;
  const result = await verifyExactByteStorageReadback({
    expectedSha256: imageBytesSha256(expectedBytes),
    read: async () => {
      reads += 1;
      return reads === 1
        ? { ok: true, bytes: wrongBytes }
        : { ok: false, message: "object temporarily unavailable" };
    },
    maxAttempts: 2,
    wait: async () => undefined,
  });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("a wrong stored object must fail closed");
  assert.equal(result.failureKind, "integrity_mismatch");
  assert.equal(result.byteLength, wrongBytes.length);
  assert.match(result.message, /digest did not match/);
});

test("exact-byte storage readback remains bounded after persistent read errors", async () => {
  let reads = 0;
  const result = await verifyExactByteStorageReadback({
    expectedSha256: "a".repeat(64),
    read: async () => {
      reads += 1;
      return { ok: false, message: "storage unavailable" };
    },
    maxAttempts: 99,
    wait: async () => undefined,
  });

  assert.equal(result.ok, false);
  if (result.ok) assert.fail("persistent read error must fail closed");
  assert.equal(result.failureKind, "readback_unavailable");
  assert.equal(result.attempts, 5);
  assert.equal(reads, 5);
});
