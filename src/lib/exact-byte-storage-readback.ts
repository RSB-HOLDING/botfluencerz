import { imageBytesSha256 } from "@/lib/image-byte-digest";

export const EXACT_BYTE_STORAGE_READBACK_MAX_ATTEMPTS = 3;
export const EXACT_BYTE_STORAGE_READBACK_RETRY_BASE_MS = 250;
export const EXACT_BYTE_STORAGE_READBACK_TIMEOUT_MS = 12_000;

type StorageReadbackAttempt =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; message: string };

export type ExactByteStorageReadbackResult =
  | {
      ok: true;
      attempts: number;
      byteLength: number;
    }
  | {
      ok: false;
      attempts: number;
      failureKind: "readback_unavailable" | "integrity_mismatch";
      message: string;
      byteLength: number | null;
    };

function boundedAttempts(value: number | undefined) {
  if (!Number.isFinite(value)) return EXACT_BYTE_STORAGE_READBACK_MAX_ATTEMPTS;
  return Math.max(1, Math.min(5, Math.floor(value as number)));
}

function defaultWait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Verify one freshly uploaded object against an immutable pre-upload digest.
 * Read failures and mismatches can be eventual-consistency artifacts, so the
 * exact same object is read again with bounded backoff. No upload is retried,
 * and success is possible only after an exact SHA-256 match.
 */
export async function verifyExactByteStorageReadback(input: {
  expectedSha256: string;
  read: (signal: AbortSignal) => Promise<StorageReadbackAttempt>;
  maxAttempts?: number;
  retryBaseMs?: number;
  readTimeoutMs?: number;
  wait?: (ms: number) => Promise<void>;
}): Promise<ExactByteStorageReadbackResult> {
  if (!/^[0-9a-f]{64}$/i.test(input.expectedSha256)) {
    throw new Error("expected_sha256_invalid");
  }

  const maxAttempts = boundedAttempts(input.maxAttempts);
  const retryBaseMs = Math.max(0, Math.min(10_000, input.retryBaseMs ?? EXACT_BYTE_STORAGE_READBACK_RETRY_BASE_MS));
  const readTimeoutMs = Math.max(1, Math.min(60_000, input.readTimeoutMs ?? EXACT_BYTE_STORAGE_READBACK_TIMEOUT_MS));
  const wait = input.wait ?? defaultWait;
  let lastFailureKind: "readback_unavailable" | "integrity_mismatch" = "readback_unavailable";
  let lastMessage = "missing object";
  let lastByteLength: number | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let readback: StorageReadbackAttempt;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | null = null;
    try {
      readback = await Promise.race([
        input.read(controller.signal),
        new Promise<StorageReadbackAttempt>((resolve) => {
          timeout = setTimeout(() => {
            controller.abort();
            resolve({ ok: false, message: "storage readback timed out" });
          }, readTimeoutMs);
        }),
      ]);
    } catch {
      readback = { ok: false, message: "storage readback threw" };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    if (readback.ok) {
      lastByteLength = readback.bytes.byteLength;
      if (imageBytesSha256(readback.bytes) === input.expectedSha256) {
        return {
          ok: true,
          attempts: attempt,
          byteLength: readback.bytes.byteLength,
        };
      }
      lastFailureKind = "integrity_mismatch";
      lastMessage = "stored object digest did not match the immutable upload digest";
    } else {
      // Once the exact path has returned wrong bytes, retain that stronger
      // integrity signal unless a later read proves the expected digest.
      if (lastFailureKind !== "integrity_mismatch") {
        lastFailureKind = "readback_unavailable";
        lastMessage = readback.message || "missing object";
        lastByteLength = null;
      }
    }

    if (attempt < maxAttempts) {
      await wait(Math.min(retryBaseMs * 2 ** (attempt - 1), 10_000));
    }
  }

  return {
    ok: false,
    attempts: maxAttempts,
    failureKind: lastFailureKind,
    message: lastMessage,
    byteLength: lastByteLength,
  };
}
