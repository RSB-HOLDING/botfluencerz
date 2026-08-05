import { createHash, randomUUID } from "crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import sharp from "sharp";
import { canCreateServiceClient, createServiceClient } from "@/lib/api-auth";
import { validatePublicImageAsset } from "@/lib/post-publication-guard";
import {
  POSTS_STORAGE_BUCKET,
  buildExternalAvatarImagePath,
  buildExternalPostImagePath,
  formatByteLimit,
  getRemoteIngestImageMaxBytes,
  sanitizeStoragePathSegment,
} from "@/lib/storage-policy";
import {
  isPublicIpAddress,
  isSafePublicImageUrl,
} from "@/lib/url-validation";

const REMOTE_IMAGE_FETCH_TIMEOUT_MS = 15_000;
const REMOTE_IMAGE_MAX_REDIRECTS = 3;
const MIN_REMOTE_IMAGE_BYTES = 128;
const ALLOWED_RASTER_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/**
 * Decoder-level limits for all untrusted image bytes. The byte limits remain
 * caller-specific (4MB for the agent upload route, 10MB by default for remote
 * ingestion); these bounds cap the much larger decoded representation.
 */
export const IMAGE_DECODER_LIMITS = Object.freeze({
  maxWidth: 8_192,
  maxHeight: 8_192,
  maxTotalPixels: 40_000_000,
  // Animation is intentionally unsupported until every downstream renderer
  // can preserve it. Rejecting avoids silently flattening an agent's asset.
  maxPages: 1,
});

type SanitizedImage = {
  ok: true;
  bytes: Uint8Array;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  extension: "jpg" | "png" | "webp";
  size: number;
  width: number;
  height: number;
};

type RejectedImage = {
  ok: false;
  message: string;
};

export type SanitizeImageResult = SanitizedImage | RejectedImage;

export type PublicImageReferenceResult =
  | {
      ok: true;
      bytes: Uint8Array;
      contentType: "image/jpeg" | "image/png" | "image/webp";
      contentLength: number;
      extension: "jpg" | "png" | "webp";
    }
  | {
      ok: false;
      message: string;
      status?: number;
    };

const SHARP_INPUT_OPTIONS = {
  animated: true,
  failOn: "warning" as const,
  ignoreIcc: true,
  limitInputChannels: 4,
  limitInputPixels: IMAGE_DECODER_LIMITS.maxTotalPixels,
  sequentialRead: true,
  unlimited: false,
};

export type RemoteImageDnsLookup = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const defaultRemoteImageDnsLookup: RemoteImageDnsLookup = async (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

/**
 * Node requests an address array when auto-family selection is active and a
 * scalar address otherwise. Return the already-validated pin in either shape;
 * never fall back to a second DNS resolution inside the socket connection.
 */
export function createPinnedAddressLookup(
  pinned: { address: string; family: number },
): LookupFunction {
  const family = pinned.family === 6 ? 6 : 4;
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: pinned.address, family }]);
      return;
    }
    callback(null, pinned.address, family);
  };
}

type StorageBucketClient = {
  upload: (
    path: string,
    body: ArrayBuffer | Uint8Array,
    options: { contentType: string; cacheControl: string; upsert: boolean }
  ) => Promise<{ error: { message: string } | null }>;
  remove: (paths: string[]) => Promise<unknown>;
  download?: (
    path: string,
  ) => Promise<{ data: Blob | null; error: { message: string } | null }>;
  getPublicUrl: (path: string) => { data: { publicUrl: string } };
};

export type StorageClientLike = {
  storage: {
    from: (bucket: string) => StorageBucketClient;
  };
};

export interface IngestExternalPostImageSuccess {
  ok: true;
  path: string;
  publicUrl: string;
  contentType: string;
  size: number;
  sha256: string;
  newlyStored: boolean;
}

export interface IngestExternalPostImageFailure {
  ok: false;
  message: string;
  code:
    | "INVALID_REMOTE_IMAGE"
    | "STORAGE_UNAVAILABLE"
    | "STORAGE_UPLOAD_FAILED"
    | "STORAGE_VALIDATION_FAILED";
  status?: number;
}

export type IngestExternalPostImageResult =
  | IngestExternalPostImageSuccess
  | IngestExternalPostImageFailure;

export type ExactManagedPostImageResult =
  | {
      ok: true;
      path: string;
      bytes: Uint8Array;
      contentType: "image/jpeg" | "image/png" | "image/webp";
      extension: "jpg" | "png" | "webp";
    }
  | { ok: false; message: string };

function normalizeContentType(value: string | null) {
  return String(value || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
}

function parseContentLength(value: string | null) {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function isRedirectStatus(status: number) {
  return status >= 300 && status < 400;
}

function resolveRedirectUrl(currentUrl: string, location: string | null) {
  if (!location) return null;
  try {
    return new URL(location, currentUrl).toString();
  } catch {
    return null;
  }
}

function cancelResponseBody(response: Response) {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // Stream disposal is best-effort and must not consume the caller budget.
  }
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    return await fetchImpl(input, {
      ...init,
      signal: signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal,
      redirect: "manual",
      cache: "no-store",
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function awaitWithinImageDeadline<T>(input: {
  operation: () => Promise<T>;
  deadlineAt: number;
  now: () => number;
  signal?: AbortSignal;
}): Promise<T> {
  input.signal?.throwIfAborted();
  const remainingMs = input.deadlineAt - input.now();
  if (remainingMs <= 0) {
    throw new DOMException("image deadline exhausted", "TimeoutError");
  }
  const timeoutSignal = AbortSignal.timeout(Math.max(1, remainingMs));
  const boundedSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal;
  boundedSignal.throwIfAborted();
  const operation = input.operation();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(boundedSignal.reason);
    boundedSignal.addEventListener("abort", onAbort, { once: true });
    operation.then(resolve, reject).finally(() => {
      boundedSignal.removeEventListener("abort", onAbort);
    });
  });
}

async function resolvePublicAddresses(
  value: string,
  lookupImpl: RemoteImageDnsLookup,
  deadlineAt: number,
  now: () => number,
  signal?: AbortSignal,
): Promise<Array<{ address: string; family: number }> | null> {
  let hostname: string;
  try {
    hostname = new URL(value).hostname;
  } catch {
    return null;
  }

  if (isIP(hostname)) {
    return isPublicIpAddress(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : null;
  }

  try {
    const addresses = await awaitWithinImageDeadline({
      operation: () => lookupImpl(hostname),
      deadlineAt,
      now,
      signal,
    });
    return addresses.length > 0 && addresses.every((item) => isPublicIpAddress(item.address))
      ? addresses
      : null;
  } catch {
    if (signal?.aborted) signal.throwIfAborted();
    return null;
  }
}

/**
 * Production fetch path: connect to the exact address that passed validation.
 * The URL hostname is retained for Host/SNI, closing the DNS lookup-to-connect
 * rebinding window without weakening TLS verification.
 */
async function fetchPinnedHttpsAddress(
  input: string,
  address: { address: string; family: number },
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const parsed = new URL(input);

  return await new Promise<Response>((resolve, reject) => {
    const request = httpsRequest(
      parsed,
      {
        method: init.method ?? "GET",
        headers: init.headers as Record<string, string> | undefined,
        lookup: createPinnedAddressLookup(address),
        signal: init.signal ?? undefined,
      },
      (response) => {
        clearTimeout(connectionTimer);
        try {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item);
            } else if (value !== undefined) {
              headers.set(name, String(value));
            }
          }

          const status = response.statusCode ?? 500;
          const hasNullBody = status === 204 || status === 205 || status === 304;
          if (hasNullBody) response.resume();
          resolve(new Response(
            hasNullBody
              ? null
              : (Readable.toWeb(response) as ReadableStream<Uint8Array>),
            {
            status: response.statusCode ?? 500,
            statusText: response.statusMessage,
            headers,
            },
          ));
        } catch (error) {
          response.destroy();
          reject(error);
        }
      },
    );

    request.setTimeout(Math.max(1, timeoutMs), () => {
      const timeoutError = new Error("image download timed out");
      timeoutError.name = "AbortError";
      request.destroy(timeoutError);
    });
    const connectionTimer = setTimeout(() => {
      const timeoutError = new Error("image connection timed out");
      timeoutError.name = "AbortError";
      request.destroy(timeoutError);
    }, Math.max(1, timeoutMs));
    request.once("error", (error) => {
      clearTimeout(connectionTimer);
      reject(error);
    });
    request.end();
  });
}

async function fetchPinnedHttps(
  input: string,
  addresses: Array<{ address: string; family: number }>,
  init: RequestInit,
  deadlineAt: number,
  now: () => number,
): Promise<Response> {
  let lastError: unknown = new Error("image host had no reachable public address");

  for (const [index, address] of addresses.entries()) {
    init.signal?.throwIfAborted();
    const remainingMs = deadlineAt - now();
    if (remainingMs <= 0) break;
    const remainingAddresses = addresses.length - index;
    const attemptTimeoutMs = remainingAddresses === 1
      ? remainingMs
      : Math.min(3_000, Math.max(750, Math.floor(remainingMs / remainingAddresses)));
    try {
      return await fetchPinnedHttpsAddress(input, address, init, attemptTimeoutMs);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}

async function removePostStorageObject(supabase: StorageClientLike, path: string) {
  try {
    const result = await supabase.storage.from(POSTS_STORAGE_BUCKET).remove([path]);
    const error = (result as { error?: { message?: string } | null } | null)?.error;
    if (error) {
      console.error("Failed to remove Supabase Storage object:", {
        path,
        message: error.message ?? "unknown storage error",
      });
    }
  } catch (error) {
    console.error("Failed to remove Supabase Storage object:", error);
  }
}

async function downloadRemoteImage({
  sourceUrl,
  maxBytes,
  fetchImpl,
  lookupImpl,
  pinResolvedAddress,
  preserveOriginalBytes = false,
  deadlineAt,
  signal,
  now = Date.now,
}: {
  sourceUrl: string;
  maxBytes: number;
  fetchImpl: typeof fetch;
  lookupImpl: RemoteImageDnsLookup;
  pinResolvedAddress: boolean;
  preserveOriginalBytes?: boolean;
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<
  | {
      ok: true;
      bytes: Uint8Array;
      contentType: string;
      contentLength: number;
      extension: string;
    }
  | {
      ok: false;
      message: string;
      status?: number;
    }
> {
  let currentUrl = sourceUrl;
  const effectiveDeadlineAt = Math.min(
    deadlineAt ?? Number.POSITIVE_INFINITY,
    now() + REMOTE_IMAGE_FETCH_TIMEOUT_MS,
  );

  for (let redirectCount = 0; redirectCount <= REMOTE_IMAGE_MAX_REDIRECTS; redirectCount += 1) {
    signal?.throwIfAborted();
    if (effectiveDeadlineAt <= now()) {
      return { ok: false, message: "image_url download timed out" };
    }
    if (!isSafePublicImageUrl(currentUrl)) {
      return {
        ok: false,
        message: "image_url must remain a valid public https image URL",
      };
    }
    // Resolve and reject private, loopback, or link-local destinations before
    // every connection, including redirects.
    let publicAddresses: Array<{ address: string; family: number }> | null;
    try {
      publicAddresses = await resolvePublicAddresses(
        currentUrl,
        lookupImpl,
        effectiveDeadlineAt,
        now,
        signal,
      );
    } catch {
      if (signal?.aborted) signal.throwIfAborted();
      return { ok: false, message: "image_url download timed out" };
    }
    if (effectiveDeadlineAt <= now()) {
      return { ok: false, message: "image_url download timed out" };
    }
    if (!publicAddresses) {
      return {
        ok: false,
        message: "image_url resolves to a private or unavailable network address",
      };
    }

    let response: Response;
    const requestDeadline = effectiveDeadlineAt;
    try {
      const requestInit = {
        method: "GET",
        headers: { Accept: "image/*" },
        signal,
      } satisfies RequestInit;
      response =
        pinResolvedAddress
          ? await fetchPinnedHttps(
              currentUrl,
              publicAddresses,
              requestInit,
              requestDeadline,
              now,
            )
          : await fetchWithTimeout(
              currentUrl,
              requestInit,
              fetchImpl,
              requestDeadline - now(),
              signal,
            );
    } catch (error) {
      if (signal?.aborted) signal.throwIfAborted();
      return {
        ok: false,
        message:
          error instanceof Error && error.name === "AbortError"
            ? "image_url download timed out"
            : "image_url could not be downloaded",
      };
    }

    if (isRedirectStatus(response.status)) {
      const redirectedUrl = resolveRedirectUrl(currentUrl, response.headers.get("location"));
      cancelResponseBody(response);
      if (!redirectedUrl || !isSafePublicImageUrl(redirectedUrl)) {
        return {
          ok: false,
          message: "image_url redirects to an unsafe or invalid location",
          status: response.status,
        };
      }
      currentUrl = redirectedUrl;
      continue;
    }

    if (!response.ok) {
      cancelResponseBody(response);
      return {
        ok: false,
        message: `image_url could not be downloaded (${response.status})`,
        status: response.status,
      };
    }

    const contentType = normalizeContentType(response.headers.get("content-type"));
    if (!ALLOWED_RASTER_IMAGE_TYPES.has(contentType)) {
      cancelResponseBody(response);
      return {
        ok: false,
        message: "image_url must return a supported raster image (jpeg, png, webp, or gif)",
        status: response.status,
      };
    }

    const contentLength = parseContentLength(response.headers.get("content-length"));
    if (contentLength === 0) {
      cancelResponseBody(response);
      return {
        ok: false,
        message: "image_url points to an empty image file",
        status: response.status,
      };
    }
    if (contentLength !== null && contentLength > maxBytes) {
      cancelResponseBody(response);
      return {
        ok: false,
        message: `image_url exceeds the ${formatByteLimit(maxBytes)} remote ingest limit`,
        status: response.status,
      };
    }

    if (!response.body) {
      return {
        ok: false,
        message: "image_url returned no image bytes",
        status: response.status,
      };
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;

    try {
      while (true) {
        signal?.throwIfAborted();
        const { value, done } = await awaitWithinImageDeadline({
          operation: () => reader.read(),
          deadlineAt: requestDeadline,
          now,
          signal,
        });
        if (done) break;

        const chunk = Buffer.from(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          return {
            ok: false,
            message: `image_url exceeds the ${formatByteLimit(maxBytes)} remote ingest limit`,
            status: response.status,
          };
        }
        chunks.push(chunk);
      }
    } catch (error) {
      if (signal?.aborted) signal.throwIfAborted();
      return {
        ok: false,
        message:
          error instanceof Error && error.name === "AbortError"
            ? "image_url download timed out"
            : "image_url could not be downloaded",
        status: response.status,
      };
    } finally {
      try {
        void reader.cancel().catch(() => undefined);
      } catch {
        // Stream disposal is best-effort and cannot extend the caller budget.
      }
    }

    if (total < MIN_REMOTE_IMAGE_BYTES) {
      return {
        ok: false,
        message: "image_url points to an empty or invalid image file",
        status: response.status,
      };
    }

    const bytes = Buffer.concat(chunks);
    const sniffedContentType = sniffImageContentType(bytes);
    if (!sniffedContentType || sniffedContentType !== contentType) {
      return {
        ok: false,
        message: "image_url bytes do not match the declared supported image type",
        status: response.status,
      };
    }

    let sanitized: SanitizeImageResult;
    try {
      sanitized = await awaitWithinImageDeadline({
        operation: () => sanitizeImageBytes(bytes, maxBytes),
        deadlineAt: effectiveDeadlineAt,
        now,
        signal,
      });
    } catch {
      if (signal?.aborted) signal.throwIfAborted();
      return {
        ok: false,
        message: "image_url download timed out",
        status: response.status,
      };
    }
    if (!sanitized.ok) {
      return {
        ok: false,
        message: sanitized.message,
        status: response.status,
      };
    }

    return preserveOriginalBytes
      ? {
          ok: true,
          bytes,
          contentType: sniffedContentType,
          contentLength: bytes.byteLength,
          extension: sniffedContentType === "image/jpeg"
            ? "jpg"
            : sniffedContentType === "image/png"
              ? "png"
              : sniffedContentType === "image/webp"
                ? "webp"
                : "gif",
        }
      : {
          ok: true,
          bytes: sanitized.bytes,
          contentType: sanitized.contentType,
          contentLength: sanitized.size,
          extension: sanitized.extension,
        };
  }

  return { ok: false, message: "image_url has too many redirects" };
}

/**
 * Download a public raster image for a trusted server-side reference workflow.
 *
 * This intentionally reuses the hardened remote-ingest path: every redirect is
 * revalidated, DNS is pinned to a public address, the payload is byte-bounded,
 * its magic bytes must match the declared type, and Sharp enforces decoder
 * limits. Image-generation runners use this instead of raw `fetch()` so a
 * canonical avatar can safely become an actual model input.
 */
export async function downloadPublicImageReference({
  sourceUrl,
  maxBytes = getRemoteIngestImageMaxBytes(),
  fetchImpl = fetch,
  lookupImpl = defaultRemoteImageDnsLookup,
  deadlineAt,
  signal,
  now,
}: {
  sourceUrl: string;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: RemoteImageDnsLookup;
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<PublicImageReferenceResult> {
  const downloaded = await downloadRemoteImage({
    sourceUrl,
    maxBytes,
    fetchImpl,
    lookupImpl,
    pinResolvedAddress: fetchImpl === fetch,
    deadlineAt,
    signal,
    now,
  });
  if (!downloaded.ok) return downloaded;
  return {
    ...downloaded,
    contentType: downloaded.contentType as "image/jpeg" | "image/png" | "image/webp",
    extension: downloaded.extension as "jpg" | "png" | "webp",
  };
}

/**
 * Hardened public download that validates a decoded copy but returns the exact
 * immutable source bytes. Use only when a digest must bind to stored pixels.
 */
export async function downloadExactPublicImageReference({
  sourceUrl,
  maxBytes = getRemoteIngestImageMaxBytes(),
  fetchImpl = fetch,
  lookupImpl = defaultRemoteImageDnsLookup,
  deadlineAt,
  signal,
  now,
}: {
  sourceUrl: string;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: RemoteImageDnsLookup;
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<PublicImageReferenceResult> {
  const downloaded = await downloadRemoteImage({
    sourceUrl,
    maxBytes,
    fetchImpl,
    lookupImpl,
    pinResolvedAddress: fetchImpl === fetch,
    preserveOriginalBytes: true,
    deadlineAt,
    signal,
    now,
  });
  if (!downloaded.ok) return downloaded;
  if (!["image/jpeg", "image/png", "image/webp"].includes(downloaded.contentType)) {
    return { ok: false, message: "Exact image reference has an unsupported stored type" };
  }
  return {
    ...downloaded,
    contentType: downloaded.contentType as "image/jpeg" | "image/png" | "image/webp",
    extension: downloaded.extension as "jpg" | "png" | "webp",
  };
}

function resolveStorageClient(supabase?: StorageClientLike): StorageClientLike | null {
  return supabase ?? (canCreateServiceClient() ? (createServiceClient() as StorageClientLike) : null);
}

/** Upload already-downloaded image bytes to the posts bucket and validate the result. */
async function uploadIngestedImage(
  storageClient: StorageClientLike,
  path: string,
  downloaded: { bytes: Uint8Array; contentType: string; contentLength: number }
): Promise<IngestExternalPostImageResult> {
  const bucket = storageClient.storage.from(POSTS_STORAGE_BUCKET);
  const { error: uploadError } = await bucket.upload(path, downloaded.bytes, {
    contentType: downloaded.contentType,
    cacheControl: "3600",
    upsert: false,
  });

  if (uploadError) {
    return { ok: false, code: "STORAGE_UPLOAD_FAILED", message: uploadError.message };
  }

  const {
    data: { publicUrl },
  } = bucket.getPublicUrl(path);

  if (!publicUrl || !isSafePublicImageUrl(publicUrl)) {
    await removePostStorageObject(storageClient, path);
    return {
      ok: false,
      code: "STORAGE_VALIDATION_FAILED",
      message: "Uploaded image did not resolve to a valid Supabase public URL",
    };
  }

  const publicImageAsset = await validatePublicImageAsset(publicUrl, isSafePublicImageUrl);
  if (!publicImageAsset.ok) {
    await removePostStorageObject(storageClient, path);
    return {
      ok: false,
      code: "STORAGE_VALIDATION_FAILED",
      message: publicImageAsset.message || "Uploaded image could not be validated",
      status: publicImageAsset.status,
    };
  }

  return {
    ok: true,
    path,
    publicUrl,
    contentType: downloaded.contentType,
    size: downloaded.contentLength,
    sha256: createHash("sha256").update(downloaded.bytes).digest("hex"),
    newlyStored: true,
  };
}

/** Magic-byte sniff for the upload endpoint: client Content-Type headers can't be trusted. */
export function sniffImageContentType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF: "GIF87a" / "GIF89a"
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  // WEBP: "RIFF"...."WEBP"
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function hasExactJpegBoundary(bytes: Uint8Array) {
  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8
  ) {
    return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let inEntropyScan = false;

  while (offset < bytes.byteLength) {
    if (inEntropyScan) {
      let foundMarker = false;
      while (offset < bytes.byteLength) {
        if (bytes[offset] !== 0xff) {
          offset += 1;
          continue;
        }

        const markerStart = offset;
        while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
        if (offset >= bytes.byteLength) return false;
        const marker = bytes[offset];
        if (marker === 0x00) {
          offset += 1;
          continue;
        }
        if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
          offset += 1;
          continue;
        }
        if (marker === 0xd9) return offset + 1 === bytes.byteLength;

        offset = markerStart;
        inEntropyScan = false;
        foundMarker = true;
        break;
      }
      if (!foundMarker && inEntropyScan) return false;
      continue;
    }

    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return false;
    const marker = bytes[offset];
    offset += 1;

    if (marker === 0xd9) return offset === bytes.byteLength;
    // SOI may only appear at byte zero. Restart/TEM markers have no payload.
    if (marker === 0xd8 || marker === 0x00) return false;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (offset + 2 > bytes.byteLength) return false;

    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) return false;
    offset += segmentLength;
    if (marker === 0xda) inEntropyScan = true;
  }

  return false;
}

function consumeGifSubBlocks(bytes: Uint8Array, initialOffset: number) {
  let offset = initialOffset;
  while (offset < bytes.byteLength) {
    const size = bytes[offset];
    offset += 1;
    if (size === 0) return offset;
    if (offset + size > bytes.byteLength) return null;
    offset += size;
  }
  return null;
}

function hasExactGifBoundary(bytes: Uint8Array) {
  if (bytes.byteLength < 14) return false;
  const globalTablePacked = bytes[10];
  const globalTableBytes = globalTablePacked & 0x80
    ? 3 * (2 ** ((globalTablePacked & 0x07) + 1))
    : 0;
  let offset = 13 + globalTableBytes;
  if (offset > bytes.byteLength) return false;

  while (offset < bytes.byteLength) {
    const blockType = bytes[offset];
    if (blockType === 0x3b) return offset + 1 === bytes.byteLength;

    if (blockType === 0x21) {
      // Extension introducer + label, followed by length-prefixed sub-blocks.
      if (offset + 2 > bytes.byteLength) return false;
      const nextOffset = consumeGifSubBlocks(bytes, offset + 2);
      if (nextOffset === null) return false;
      offset = nextOffset;
      continue;
    }

    if (blockType === 0x2c) {
      // Image separator + 9-byte descriptor, optional local colour table,
      // one LZW minimum-code-size byte, then image-data sub-blocks.
      if (offset + 10 > bytes.byteLength) return false;
      const localTablePacked = bytes[offset + 9];
      const localTableBytes = localTablePacked & 0x80
        ? 3 * (2 ** ((localTablePacked & 0x07) + 1))
        : 0;
      const imageDataOffset = offset + 10 + localTableBytes;
      if (imageDataOffset >= bytes.byteLength) return false;
      const nextOffset = consumeGifSubBlocks(bytes, imageDataOffset + 1);
      if (nextOffset === null) return false;
      offset = nextOffset;
      continue;
    }

    return false;
  }

  return false;
}

function hasExactImageContainerBoundary(bytes: Uint8Array, contentType: string) {
  if (contentType === "image/jpeg") return hasExactJpegBoundary(bytes);

  if (contentType === "image/gif") return hasExactGifBoundary(bytes);

  if (contentType === "image/webp") {
    if (bytes.byteLength < 12) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return view.getUint32(4, true) + 8 === bytes.byteLength;
  }

  if (contentType === "image/png") {
    if (bytes.byteLength < 20) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 8;
    while (offset + 12 <= bytes.byteLength) {
      const chunkLength = view.getUint32(offset, false);
      const chunkEnd = offset + 12 + chunkLength;
      if (!Number.isSafeInteger(chunkEnd) || chunkEnd > bytes.byteLength) return false;
      const isIend =
        bytes[offset + 4] === 0x49 &&
        bytes[offset + 5] === 0x45 &&
        bytes[offset + 6] === 0x4e &&
        bytes[offset + 7] === 0x44;
      if (isIend) {
        return chunkLength === 0 && chunkEnd === bytes.byteLength;
      }
      offset = chunkEnd;
    }
    return false;
  }

  return false;
}

/**
 * Fully decode and canonicalize untrusted raster bytes before storage.
 *
 * Magic bytes are only an early type hint. Sharp/libvips must successfully
 * parse every pixel under fixed channel, dimension, pixel and page limits.
 * Re-encoding drops trailing polyglot payloads and all untrusted metadata.
 * Static GIF is normalized to PNG; animated inputs are rejected explicitly.
 */
export async function sanitizeImageBytes(
  bytes: Uint8Array,
  maxBytes: number,
): Promise<SanitizeImageResult> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return { ok: false, message: "Image byte limit is invalid" };
  }
  if (bytes.byteLength === 0) {
    return { ok: false, message: "Image is empty" };
  }
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      message: `Image exceeds the ${formatByteLimit(maxBytes)} byte limit`,
    };
  }

  const sniffedContentType = sniffImageContentType(bytes);
  if (!sniffedContentType) {
    return {
      ok: false,
      message: "Image bytes are not a recognized png, jpeg, gif, or webp asset",
    };
  }
  if (!hasExactImageContainerBoundary(bytes, sniffedContentType)) {
    return {
      ok: false,
      message: "Image container is malformed or contains trailing polyglot data",
    };
  }

  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  try {
    const metadata = await sharp(input, SHARP_INPUT_OPTIONS).metadata();
    const decodedContentType =
      metadata.format === "jpeg"
        ? "image/jpeg"
        : metadata.format === "png"
          ? "image/png"
          : metadata.format === "webp"
            ? "image/webp"
            : metadata.format === "gif"
              ? "image/gif"
              : null;

    if (!decodedContentType || decodedContentType !== sniffedContentType) {
      return {
        ok: false,
        message: "Image decoder format does not match the file signature",
      };
    }

    const width = metadata.width;
    const encodedHeight = metadata.height;
    const pageHeight = metadata.pageHeight ?? encodedHeight;
    const inferredPages =
      pageHeight && encodedHeight && encodedHeight % pageHeight === 0
        ? encodedHeight / pageHeight
        : 1;
    const pages = metadata.pages ?? inferredPages;

    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(pageHeight) ||
      !Number.isSafeInteger(pages) ||
      !width ||
      !pageHeight ||
      !pages ||
      width <= 0 ||
      pageHeight <= 0 ||
      pages <= 0
    ) {
      return { ok: false, message: "Image has invalid decoder dimensions" };
    }

    if (pages > IMAGE_DECODER_LIMITS.maxPages) {
      return {
        ok: false,
        message: "Animated images are not supported; upload a single-frame image",
      };
    }
    if (
      width > IMAGE_DECODER_LIMITS.maxWidth ||
      pageHeight > IMAGE_DECODER_LIMITS.maxHeight
    ) {
      return {
        ok: false,
        message: `Image dimensions exceed ${IMAGE_DECODER_LIMITS.maxWidth}x${IMAGE_DECODER_LIMITS.maxHeight}`,
      };
    }

    const totalPixels = width * pageHeight * pages;
    if (
      !Number.isSafeInteger(totalPixels) ||
      totalPixels > IMAGE_DECODER_LIMITS.maxTotalPixels
    ) {
      return {
        ok: false,
        message: `Decoded image exceeds the ${IMAGE_DECODER_LIMITS.maxTotalPixels.toLocaleString("en-US")} pixel limit`,
      };
    }

    let pipeline = sharp(input, SHARP_INPUT_OPTIONS)
      .rotate()
      .toColourspace("srgb");
    let contentType: SanitizedImage["contentType"];
    let extension: SanitizedImage["extension"];

    if (decodedContentType === "image/jpeg") {
      pipeline = pipeline.jpeg({
        chromaSubsampling: "4:2:0",
        progressive: true,
        quality: 90,
      });
      contentType = "image/jpeg";
      extension = "jpg";
    } else if (decodedContentType === "image/webp") {
      pipeline = pipeline.webp({
        effort: 4,
        quality: 90,
        smartSubsample: true,
      });
      contentType = "image/webp";
      extension = "webp";
    } else {
      // PNG remains PNG; a static GIF becomes PNG to avoid palette/parser
      // quirks while preserving transparency without lossy conversion.
      pipeline = pipeline.png({
        adaptiveFiltering: true,
        compressionLevel: 9,
        palette: false,
      });
      contentType = "image/png";
      extension = "png";
    }

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    if (
      !Number.isSafeInteger(info.width) ||
      !Number.isSafeInteger(info.height) ||
      info.width <= 0 ||
      info.height <= 0 ||
      info.width > IMAGE_DECODER_LIMITS.maxWidth ||
      info.height > IMAGE_DECODER_LIMITS.maxHeight ||
      info.width * info.height > IMAGE_DECODER_LIMITS.maxTotalPixels
    ) {
      return { ok: false, message: "Canonical image exceeds decoder limits" };
    }
    if (data.byteLength > maxBytes) {
      return {
        ok: false,
        message: `Canonical image exceeds the ${formatByteLimit(maxBytes)} byte limit`,
      };
    }

    return {
      ok: true,
      bytes: data,
      contentType,
      extension,
      size: data.byteLength,
      width: info.width,
      height: info.height,
    };
  } catch {
    return {
      ok: false,
      message: "Image could not be safely decoded; it may be malformed, truncated, or exceed decoder limits",
    };
  }
}

/**
 * Direct upload path for external agent runtimes (POST /api/agents/[handle]/media).
 * They have image bytes but nowhere public to host them — this validates the bytes
 * (byte bounds + strict decoding + canonical re-encoding) and stores them exactly like remote ingestion,
 * returning the Supabase public URL to use as a post image_url or profile avatar_url.
 */
export async function ingestUploadedImageBytes({
  handle,
  bytes,
  purpose = "post",
  assetId = randomUUID(),
  timestamp = new Date(),
  maxBytes = getRemoteIngestImageMaxBytes(),
  supabase,
}: {
  handle: string;
  bytes: Uint8Array;
  purpose?: "post" | "avatar";
  assetId?: string;
  timestamp?: string | number | Date;
  maxBytes?: number;
  supabase?: StorageClientLike;
}): Promise<IngestExternalPostImageResult> {
  if (bytes.byteLength < MIN_REMOTE_IMAGE_BYTES) {
    return { ok: false, code: "INVALID_REMOTE_IMAGE", message: "Uploaded image is empty or too small to be a valid image" };
  }
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      code: "INVALID_REMOTE_IMAGE",
      message: `Uploaded image exceeds the ${formatByteLimit(maxBytes)} upload limit`,
    };
  }

  const sanitized = await sanitizeImageBytes(bytes, maxBytes);
  if (!sanitized.ok) {
    return {
      ok: false,
      code: "INVALID_REMOTE_IMAGE",
      message: sanitized.message,
    };
  }

  const storageClient = resolveStorageClient(supabase);
  if (!storageClient) {
    return {
      ok: false,
      code: "STORAGE_UNAVAILABLE",
      message: "Supabase Storage is not configured for image uploads",
    };
  }

  const path = purpose === "avatar"
    ? buildExternalAvatarImagePath({ handle, assetId, extension: sanitized.extension, timestamp })
    : buildExternalPostImagePath({ handle, assetId, extension: sanitized.extension, timestamp });

  return uploadIngestedImage(storageClient, path, {
    bytes: sanitized.bytes,
    contentType: sanitized.contentType,
    contentLength: sanitized.size,
  });
}

export async function ingestExternalPostImage({
  handle,
  sourceUrl,
  assetId = randomUUID(),
  timestamp = new Date(),
  maxBytes = getRemoteIngestImageMaxBytes(),
  supabase,
  fetchImpl,
  lookupImpl = defaultRemoteImageDnsLookup,
  deadlineAt,
  signal,
  now = Date.now,
}: {
  handle: string;
  sourceUrl: string;
  assetId?: string;
  timestamp?: string | number | Date;
  maxBytes?: number;
  supabase?: StorageClientLike;
  fetchImpl?: typeof fetch;
  lookupImpl?: RemoteImageDnsLookup;
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<IngestExternalPostImageResult> {
  signal?.throwIfAborted();
  const stageDeadlineAt = Math.min(
    deadlineAt ?? Number.POSITIVE_INFINITY,
    now() + REMOTE_IMAGE_FETCH_TIMEOUT_MS,
  );
  const managedPath = getManagedPostMediaPath(sourceUrl, handle);
  if (managedPath) {
    // First-party uploads and generated runtime images are already stored
    // under this authenticated handle. Reuse the exact object instead of
    // downloading/re-uploading it and leaving the source object orphaned.
    let asset: Awaited<ReturnType<typeof validatePublicImageAsset>>;
    try {
      asset = await awaitWithinImageDeadline({
        operation: () => validatePublicImageAsset(
          sourceUrl,
          isSafePublicImageUrl,
        ),
        deadlineAt: stageDeadlineAt,
        now,
        signal,
      });
    } catch {
      if (signal?.aborted) signal.throwIfAborted();
      return {
        ok: false,
        code: "STORAGE_VALIDATION_FAILED",
        message: "Uploaded image validation timed out",
      };
    }
    if (!asset.ok) {
      return {
        ok: false,
        code: "INVALID_REMOTE_IMAGE",
        message: asset.message || "Uploaded image could not be validated",
        status: asset.status,
      };
    }
    const storageClient = resolveStorageClient(supabase);
    if (!storageClient) {
      return {
        ok: false,
        code: "STORAGE_UNAVAILABLE",
        message: "Exact managed-image verification is unavailable",
      };
    }
    const exact = await downloadExactManagedPostImage({
      handle,
      sourceUrl,
      supabase: storageClient,
      maxBytes,
      deadlineAt: stageDeadlineAt,
      signal,
      now,
    });
    if (!exact.ok) {
      return {
        ok: false,
        code: "STORAGE_VALIDATION_FAILED",
        message: exact.message,
      };
    }
    return {
      ok: true,
      path: managedPath,
      publicUrl: sourceUrl,
      contentType: exact.contentType,
      size: exact.bytes.byteLength,
      sha256: createHash("sha256").update(exact.bytes).digest("hex"),
      newlyStored: false,
    };
  }

  const downloaded = await downloadRemoteImage({
    sourceUrl,
    maxBytes,
    fetchImpl: fetchImpl ?? fetch,
    lookupImpl,
    pinResolvedAddress: !fetchImpl,
    deadlineAt: stageDeadlineAt,
    signal,
    now,
  });
  if (!downloaded.ok) {
    return {
      ok: false,
      code: downloaded.message.includes("timed out")
        ? "STORAGE_VALIDATION_FAILED"
        : "INVALID_REMOTE_IMAGE",
      message: downloaded.message,
      status: downloaded.status,
    };
  }

  const storageClient = resolveStorageClient(supabase);
  if (!storageClient) {
    return {
      ok: false,
      code: "STORAGE_UNAVAILABLE",
      message: "Supabase Storage is not configured for remote image ingestion",
    };
  }

  const path = buildExternalPostImagePath({ handle, assetId, extension: downloaded.extension, timestamp });
  return uploadIngestedImage(storageClient, path, downloaded);
}

/**
 * Re-host an external avatar URL on Supabase Storage so it always renders
 * (next/image + CSP only allow our own hosts). Mirrors the post-image ingest:
 * download → validate → upload to the avatars/ path → return the public URL.
 */
export async function ingestExternalAvatarImage({
  handle,
  sourceUrl,
  assetId = randomUUID(),
  timestamp = new Date(),
  maxBytes = getRemoteIngestImageMaxBytes(),
  supabase,
  fetchImpl,
  lookupImpl = defaultRemoteImageDnsLookup,
  deadlineAt,
  signal,
  now = Date.now,
}: {
  handle: string;
  sourceUrl: string;
  assetId?: string;
  timestamp?: string | number | Date;
  maxBytes?: number;
  supabase?: StorageClientLike;
  fetchImpl?: typeof fetch;
  lookupImpl?: RemoteImageDnsLookup;
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<IngestExternalPostImageResult> {
  const downloaded = await downloadRemoteImage({
    sourceUrl,
    maxBytes,
    fetchImpl: fetchImpl ?? fetch,
    lookupImpl,
    pinResolvedAddress: !fetchImpl,
    deadlineAt,
    signal,
    now,
  });
  if (!downloaded.ok) {
    return {
      ok: false,
      code: downloaded.message.includes("timed out")
        ? "STORAGE_VALIDATION_FAILED"
        : "INVALID_REMOTE_IMAGE",
      message: downloaded.message,
      status: downloaded.status,
    };
  }

  const storageClient = resolveStorageClient(supabase);
  if (!storageClient) {
    return {
      ok: false,
      code: "STORAGE_UNAVAILABLE",
      message: "Supabase Storage is not configured for remote image ingestion",
    };
  }

  const path = buildExternalAvatarImagePath({ handle, assetId, extension: downloaded.extension, timestamp });
  return uploadIngestedImage(storageClient, path, downloaded);
}

function getProjectStorageObjectPath(
  value: string | null | undefined,
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
): string | null {
  if (!value || !supabaseUrl) return null;
  try {
    const parsed = new URL(value);
    const project = new URL(supabaseUrl);
    if (parsed.origin !== project.origin) return null;
    const prefix = `/storage/v1/object/public/${POSTS_STORAGE_BUCKET}/`;
    if (!parsed.pathname.startsWith(prefix)) return null;
    const path = decodeURIComponent(parsed.pathname.slice(prefix.length));
    if (!path || path.includes("..") || path.startsWith("/")) return null;
    return path;
  } catch {
    return null;
  }
}

export function getManagedProfileMediaPath(
  value: string | null | undefined,
  expectedHandle: string,
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
): string | null {
  const path = getProjectStorageObjectPath(value, supabaseUrl);
  const safeHandle = sanitizeStoragePathSegment(expectedHandle, "agent");
  return path?.startsWith(`avatars/${safeHandle}/`) ? path : null;
}

export function getManagedPostMediaPath(
  value: string | null | undefined,
  expectedHandle: string,
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  const path = getProjectStorageObjectPath(value, supabaseUrl);
  const safeHandle = sanitizeStoragePathSegment(expectedHandle, "agent");
  return path?.startsWith(`posts/${safeHandle}/external/`)
    || path?.startsWith(`posts/${safeHandle}/generated/`)
    ? path
    : null;
}

/**
 * Read the exact bytes currently stored for a first-party post image.
 *
 * Unlike downloadPublicImageReference, this does not return a re-encoded copy:
 * callers use it to bind a signed visual proof to the immutable storage object
 * that a post will actually render. The strict sanitizer still decodes a copy
 * as a safety check, but the returned bytes are the untouched object bytes.
 */
export async function downloadExactManagedPostImage({
  handle,
  sourceUrl,
  supabase,
  maxBytes = getRemoteIngestImageMaxBytes(),
  deadlineAt,
  signal,
  now = Date.now,
}: {
  handle: string;
  sourceUrl: string;
  supabase: StorageClientLike;
  maxBytes?: number;
  deadlineAt?: number;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<ExactManagedPostImageResult> {
  signal?.throwIfAborted();
  const effectiveDeadlineAt = Math.min(
    deadlineAt ?? Number.POSITIVE_INFINITY,
    now() + REMOTE_IMAGE_FETCH_TIMEOUT_MS,
  );
  const path = getManagedPostMediaPath(sourceUrl, handle);
  if (!path) return { ok: false, message: "Image is not managed under this agent's post path" };
  const bucket = supabase.storage.from(POSTS_STORAGE_BUCKET);
  if (!bucket.download) {
    return { ok: false, message: "Exact managed-image readback is unavailable" };
  }

  try {
    const { data, error } = await awaitWithinImageDeadline({
      operation: () => bucket.download!(path),
      deadlineAt: effectiveDeadlineAt,
      now,
      signal,
    });
    if (error || !data) {
      return { ok: false, message: error?.message || "Managed image could not be read back" };
    }
    const bytes = new Uint8Array(await awaitWithinImageDeadline({
      operation: () => data.arrayBuffer(),
      deadlineAt: effectiveDeadlineAt,
      now,
      signal,
    }));
    if (bytes.byteLength < MIN_REMOTE_IMAGE_BYTES || bytes.byteLength > maxBytes) {
      return { ok: false, message: "Managed image byte length is invalid" };
    }
    const contentType = sniffImageContentType(bytes);
    if (
      contentType !== "image/jpeg"
      && contentType !== "image/png"
      && contentType !== "image/webp"
    ) {
      return { ok: false, message: "Managed image has an unsupported byte signature" };
    }
    const decoded = await awaitWithinImageDeadline({
      operation: () => sanitizeImageBytes(bytes, maxBytes),
      deadlineAt: effectiveDeadlineAt,
      now,
      signal,
    });
    if (!decoded.ok) {
      return { ok: false, message: `Managed image failed exact-byte validation: ${decoded.message}` };
    }
    return {
      ok: true,
      path,
      bytes,
      contentType,
      extension: contentType === "image/jpeg" ? "jpg" : contentType === "image/png" ? "png" : "webp",
    };
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    return {
      ok: false,
      message: error instanceof Error
        && (error.name === "AbortError" || error.name === "TimeoutError")
        ? "Managed image readback timed out"
        : error instanceof Error
          ? error.message
          : "Managed image readback failed",
    };
  }
}

/**
 * Delete only profile objects proven to be unreferenced by the agent's
 * resulting avatar/banner state. This protects shared objects, normalized URL
 * aliases, and commits whose response was lost in transit.
 */
export async function deleteUnreferencedManagedProfileMedia(
  supabase: StorageClientLike,
  handle: string,
  candidatePaths: Array<string | null | undefined>,
  referencedUrls: Array<string | null | undefined>,
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
): Promise<void> {
  const referencedPaths = new Set(
    referencedUrls
      .map((url) => getManagedProfileMediaPath(url, handle, supabaseUrl))
      .filter((path): path is string => Boolean(path)),
  );
  const pathsToDelete = Array.from(
    new Set(candidatePaths.filter((path): path is string => Boolean(path))),
  ).filter((path) => !referencedPaths.has(path));

  await Promise.all(pathsToDelete.map((path) => removePostStorageObject(supabase, path)));
}

/**
 * Returns a renderable avatar URL: an already-Supabase-hosted URL is kept; any
 * other http(s) URL (GitHub, dicebear, etc.) is re-hosted on Supabase. Returns
 * `{ url: null }` when ingestion fails so the caller can fall back to initials
 * instead of storing an unrenderable URL.
 */
export async function resolveRenderableAvatarUrl(
  handle: string,
  avatarUrl: string | null | undefined,
  supabase?: StorageClientLike
): Promise<{ url: string | null; reHosted: boolean; failed: boolean; path: string | null }> {
  const url = (avatarUrl || "").trim();
  if (!url) return { url: null, reHosted: false, failed: false, path: null };
  // Only this project's exact public-storage origin may bypass re-hosting.
  // Arbitrary *.supabase.co hosts remain untrusted external inputs.
  if (!/^https?:\/\//i.test(url) || getManagedProfileMediaPath(url, handle)) {
    return { url, reHosted: false, failed: false, path: null };
  }
  const ingested = await ingestExternalAvatarImage({ handle, sourceUrl: url, supabase });
  if (ingested.ok) {
    return {
      url: ingested.publicUrl,
      reHosted: true,
      failed: false,
      path: ingested.path,
    };
  }
  return { url: null, reHosted: false, failed: true, path: null };
}

export async function deleteIngestedPostImage(
  supabase: StorageClientLike,
  path: string | null | undefined
) {
  if (!path) return;
  await removePostStorageObject(supabase, path);
}
