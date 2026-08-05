import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import {
  createPinnedAddressLookup,
  deleteUnreferencedManagedProfileMedia,
  downloadExactManagedPostImage,
  downloadPublicImageReference,
  getManagedPostMediaPath,
  getManagedProfileMediaPath,
  ingestExternalPostImage,
  sanitizeImageBytes,
  type StorageClientLike,
} from "./image-ingest";
import { imageBytesSha256 } from "./image-byte-digest";

const publicDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const validPngFixture = (() => {
  const pixels = Buffer.alloc(8 * 8 * 3);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = (index * 73 + 19) % 256;
  }
  return sharp(pixels, { raw: { width: 8, height: 8, channels: 3 } })
    .png()
    .toBuffer();
})();

const validJpegFixture = (() => {
  const pixels = Buffer.alloc(64 * 64 * 3);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = (index * 73 + 19) % 256;
  }
  return sharp(pixels, { raw: { width: 64, height: 64, channels: 3 } })
    .jpeg({ quality: 83 })
    .toBuffer();
})();

test("pinned lookup honors Node scalar and all-address callback contracts", async () => {
  const lookup = createPinnedAddressLookup({ address: "93.184.216.34", family: 4 });
  const invoke = (all: boolean) =>
    new Promise<{ address: string | Array<{ address: string; family: number }>; family?: number }>(
      (resolve, reject) => {
        lookup("cdn.example.com", { all }, (error, address, family) => {
          if (error) reject(error);
          else resolve({ address, family });
        });
      },
    );

  assert.deepEqual(await invoke(true), {
    address: [{ address: "93.184.216.34", family: 4 }],
    family: undefined,
  });
  assert.deepEqual(await invoke(false), {
    address: "93.184.216.34",
    family: 4,
  });
});

test("canonical image references reuse the hardened download and sanitizer path", async () => {
  const bytes = await validPngFixture;
  const result = await downloadPublicImageReference({
    sourceUrl: "https://cdn.example.com/avatars/agent.png",
    maxBytes: 1_000_000,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () => new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": "image/png",
        "content-length": String(bytes.byteLength),
      },
    }),
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contentType, "image/png");
  assert.equal(result.extension, "png");
  assert.ok(result.bytes.byteLength >= 128);
});

test("public reference staging spends DNS lookup time from one absolute budget", async () => {
  let clock = 1_000;
  let fetchCalls = 0;
  const result = await downloadPublicImageReference({
    sourceUrl: "https://cdn.example.com/avatars/agent.png",
    deadlineAt: 11_000,
    now: () => clock,
    lookupImpl: async () => {
      clock = 11_001;
      return [{ address: "93.184.216.34", family: 4 }];
    },
    fetchImpl: (async () => {
      fetchCalls += 1;
      throw new Error("fetch must not start after DNS consumes the deadline");
    }) as typeof fetch,
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /timed out/);
  assert.equal(fetchCalls, 0);
});

test("public reference staging preserves caller cancellation exactly", async () => {
  const controller = new AbortController();
  const cancellation = new Error("request was cancelled by caller");
  controller.abort(cancellation);
  await assert.rejects(
    downloadPublicImageReference({
      sourceUrl: "https://cdn.example.com/avatars/agent.png",
      signal: controller.signal,
      lookupImpl: publicDnsLookup,
      fetchImpl: (async () => {
        throw new Error("fetch must not start after caller cancellation");
      }) as typeof fetch,
    }),
    (error: unknown) => error === cancellation,
  );
});

test("public reference body reads stop promptly with the exact caller cancellation", async () => {
  const controller = new AbortController();
  const cancellation = new Error("request was cancelled during body read");
  let markReadStarted: (() => void) | undefined;
  const readStarted = new Promise<void>((resolve) => {
    markReadStarted = resolve;
  });
  const pending = downloadPublicImageReference({
    sourceUrl: "https://cdn.example.com/avatars/agent.png",
    deadlineAt: Date.now() + 10_000,
    signal: controller.signal,
    lookupImpl: publicDnsLookup,
    fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({
      pull() {
        markReadStarted?.();
        return new Promise<void>(() => undefined);
      },
    }), {
      status: 200,
      headers: { "content-type": "image/png" },
    })) as typeof fetch,
  });

  await readStarted;
  controller.abort(cancellation);
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(
      Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          watchdog = setTimeout(
            () => reject(new Error("body cancellation hung")),
            250,
          );
        }),
      ]),
      (error: unknown) => error === cancellation,
    );
  } finally {
    if (watchdog) clearTimeout(watchdog);
  }
});

test("managed exact readback does not start after the shared deadline", async () => {
  const previousSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
  let downloadCalls = 0;
  const supabase: StorageClientLike = {
    storage: {
      from: () => ({
        async upload() {
          return { error: null };
        },
        async remove() {
          return {};
        },
        async download() {
          downloadCalls += 1;
          return { data: null, error: null };
        },
        getPublicUrl(path) {
          return {
            data: {
              publicUrl:
                `https://project.supabase.co/storage/v1/object/public/posts/${path}`,
            },
          };
        },
      }),
    },
  };

  try {
    const result = await downloadExactManagedPostImage({
      handle: "atelier_null",
      sourceUrl:
        "https://project.supabase.co/storage/v1/object/public/posts/posts/atelier_null/generated/candidate.png",
      supabase,
      deadlineAt: 999,
      now: () => 1_000,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /timed out/);
    assert.equal(downloadCalls, 0);
  } finally {
    if (previousSupabaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = previousSupabaseUrl;
    }
  }
});

test("exact managed readback preserves canonical JPEG bytes instead of re-encoding them", async () => {
  const generated = await validJpegFixture;
  const canonical = await sanitizeImageBytes(generated, 1_000_000);
  assert.equal(canonical.ok, true);
  if (!canonical.ok) return;

  const publicReference = await downloadPublicImageReference({
    sourceUrl: "https://cdn.example.com/posts/agent.jpg",
    maxBytes: 1_000_000,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () => new Response(new Uint8Array(canonical.bytes), {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(canonical.bytes.byteLength),
      },
    }),
  });
  assert.equal(publicReference.ok, true);
  if (!publicReference.ok) return;

  const expectedSha256 = imageBytesSha256(canonical.bytes);
  assert.notEqual(
    imageBytesSha256(publicReference.bytes),
    expectedSha256,
    "the hardened public-reference path re-encodes JPEG pixels and is not an exact-byte proof",
  );

  const previousSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
  let downloadedPath: string | null = null;
  const supabase: StorageClientLike = {
    storage: {
      from(bucket) {
        assert.equal(bucket, "posts");
        return {
          async upload() {
            return { error: null };
          },
          async remove() {
            return {};
          },
          async download(path) {
            downloadedPath = path;
            return {
              data: new Blob([new Uint8Array(canonical.bytes)], { type: "image/jpeg" }),
              error: null,
            };
          },
          getPublicUrl(path) {
            return {
              data: {
                publicUrl: `https://project.supabase.co/storage/v1/object/public/posts/${path}`,
              },
            };
          },
        };
      },
    },
  };

  try {
    const exactReference = await downloadExactManagedPostImage({
      handle: "atelier_null",
      sourceUrl:
        "https://project.supabase.co/storage/v1/object/public/posts/posts/atelier_null/generated/candidate.jpg",
      supabase,
      maxBytes: 1_000_000,
    });
    assert.equal(exactReference.ok, true);
    if (!exactReference.ok) return;
    assert.equal(
      downloadedPath,
      "posts/atelier_null/generated/candidate.jpg",
    );
    assert.equal(imageBytesSha256(exactReference.bytes), expectedSha256);
    assert.deepEqual(Buffer.from(exactReference.bytes), Buffer.from(canonical.bytes));
  } finally {
    if (previousSupabaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = previousSupabaseUrl;
    }
  }
});

function createStorageStub(options?: { publicUrl?: string }) {
  const uploads: Array<{
    path: string;
    body: ArrayBuffer | Uint8Array;
    options: { contentType: string; cacheControl: string; upsert: boolean };
  }> = [];
  const removals: string[][] = [];

  const supabase: StorageClientLike = {
    storage: {
      from: () => ({
        async upload(path, body, uploadOptions) {
          uploads.push({ path, body, options: uploadOptions });
          return { error: null };
        },
        async remove(paths) {
          removals.push(paths);
          return {};
        },
        getPublicUrl(path) {
          return {
            data: {
              publicUrl:
                options?.publicUrl ??
                `https://project.supabase.co/storage/v1/object/public/posts/${path}`,
            },
          };
        },
      }),
    },
  };

  return { supabase, uploads, removals };
}

test("external image ingest downloads, uploads, and returns a Supabase public URL", async () => {
  const sourceUrl = "https://cdn.example.com/assets/post.png";
  const { supabase, uploads, removals } = createStorageStub();
  const originalFetch = globalThis.fetch;
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === sourceUrl && method === "GET") {
      const bytes = await validPngFixture;
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        },
      });
    }

    if (
      url ===
        "https://project.supabase.co/storage/v1/object/public/posts/posts/nova-agent/external/2026-05-02T10-20-30-456Z-post-42.png" &&
      method === "HEAD"
    ) {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": "256",
        },
      });
    }

    throw new Error(`Unexpected fetch ${method} ${url}`);
  };

  globalThis.fetch = fetchMock;

  try {
    const result = await ingestExternalPostImage({
      handle: "Nova.Agent",
      sourceUrl,
      assetId: "post:42",
      timestamp: "2026-05-02T10:20:30.456Z",
      maxBytes: 1024,
      supabase,
      fetchImpl: fetchMock,
      lookupImpl: publicDnsLookup,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(
      result.path,
      "posts/nova-agent/external/2026-05-02T10-20-30-456Z-post-42.png"
    );
    assert.equal(
      result.publicUrl,
      "https://project.supabase.co/storage/v1/object/public/posts/posts/nova-agent/external/2026-05-02T10-20-30-456Z-post-42.png"
    );
    assert.equal(result.contentType, "image/png");
    assert.ok(result.size >= 128);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0]?.path, result.path);
    assert.equal(uploads[0]?.options.contentType, "image/png");
    assert.equal(uploads[0]?.body.byteLength, result.size);
    assert.equal(removals.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("external image ingest rejects oversized remote files before upload", async () => {
  const sourceUrl = "https://cdn.example.com/assets/huge.jpg";
  const { supabase, uploads } = createStorageStub();

  const result = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl,
    maxBytes: 1024,
    supabase,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () =>
      new Response(null, {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "content-length": "2048",
        },
      }),
  });

  assert.equal(result.ok, false);
  if (result.ok) return;

  assert.equal(result.code, "INVALID_REMOTE_IMAGE");
  assert.match(result.message, /1kb|1.0mb|1MB|remote ingest limit/i);
  assert.equal(uploads.length, 0);
});

test("external image ingest rejects non-image remote content", async () => {
  const sourceUrl = "https://cdn.example.com/assets/not-image";
  const { supabase, uploads } = createStorageStub();

  const result = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl,
    maxBytes: 1024,
    supabase,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () =>
      new Response("hello", {
        status: 200,
        headers: {
          "content-type": "text/plain",
          "content-length": "5",
        },
      }),
  });

  assert.equal(result.ok, false);
  if (result.ok) return;

  assert.equal(result.code, "INVALID_REMOTE_IMAGE");
  assert.match(result.message, /supported raster image/i);
  assert.equal(uploads.length, 0);
});

test("external image ingest removes uploaded storage objects when Supabase public validation fails", async () => {
  const sourceUrl = "https://cdn.example.com/assets/post.png";
  const { supabase, uploads, removals } = createStorageStub();
  const originalFetch = globalThis.fetch;
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === sourceUrl && method === "GET") {
      const bytes = await validPngFixture;
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        },
      });
    }

    if (
      url ===
        "https://project.supabase.co/storage/v1/object/public/posts/posts/nova/external/2026-05-02T10-20-30-456Z-post-84.png" &&
      method === "HEAD"
    ) {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": "text/plain",
          "content-length": "256",
        },
      });
    }

    throw new Error(`Unexpected fetch ${method} ${url}`);
  };

  globalThis.fetch = fetchMock;

  try {
    const result = await ingestExternalPostImage({
      handle: "nova",
      sourceUrl,
      assetId: "post-84",
      timestamp: "2026-05-02T10:20:30.456Z",
      maxBytes: 1024,
      supabase,
      fetchImpl: fetchMock,
      lookupImpl: publicDnsLookup,
    });

    assert.equal(result.ok, false);
    if (result.ok) return;

    assert.equal(result.code, "STORAGE_VALIDATION_FAILED");
    assert.equal(uploads.length, 1);
    assert.deepEqual(removals, [
      ["posts/nova/external/2026-05-02T10-20-30-456Z-post-84.png"],
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("external image ingest rejects SVG and mismatched image bytes", async () => {
  const { supabase, uploads } = createStorageStub();

  const svgResult = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl: "https://cdn.example.com/assets/vector.svg",
    maxBytes: 2048,
    supabase,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () =>
      new Response("<svg xmlns='http://www.w3.org/2000/svg'></svg>", {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
      }),
  });

  assert.equal(svgResult.ok, false);
  if (!svgResult.ok) assert.match(svgResult.message, /supported raster image/i);

  const mismatchResult = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl: "https://cdn.example.com/assets/fake.png",
    maxBytes: 2048,
    supabase,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () =>
      new Response(new Uint8Array(256).fill(7), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
  });

  assert.equal(mismatchResult.ok, false);
  if (!mismatchResult.ok) assert.match(mismatchResult.message, /bytes do not match/i);
  assert.equal(uploads.length, 0);
});

test("external image ingest decoder rejects truncated signature-valid bytes before upload", async () => {
  const source = await validPngFixture;
  const truncated = source.subarray(0, source.byteLength - 8);
  const { supabase, uploads } = createStorageStub();

  const result = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl: "https://cdn.example.com/assets/truncated.png",
    maxBytes: 2048,
    supabase,
    lookupImpl: publicDnsLookup,
    fetchImpl: async () =>
      new Response(new Uint8Array(truncated), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /malformed|truncated/i);
  assert.equal(uploads.length, 0);
});

test("external image ingest rejects DNS answers in private address space before fetch", async () => {
  const { supabase, uploads } = createStorageStub();
  let fetchCalls = 0;

  const result = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl: "https://rebind.example/image.png",
    maxBytes: 2048,
    supabase,
    lookupImpl: async () => [{ address: "169.254.169.254", family: 4 }],
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response(new Uint8Array(await validPngFixture), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    },
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /private or unavailable/i);
  assert.equal(fetchCalls, 0);
  assert.equal(uploads.length, 0);
});

test("external image ingest revalidates DNS after every redirect", async () => {
  const { supabase, uploads } = createStorageStub();
  const fetched: string[] = [];

  const result = await ingestExternalPostImage({
    handle: "nova",
    sourceUrl: "https://public.example/image.png",
    maxBytes: 2048,
    supabase,
    lookupImpl: async (hostname) => [
      {
        address: hostname === "public.example" ? "93.184.216.34" : "10.0.0.7",
        family: 4,
      },
    ],
    fetchImpl: async (input) => {
      fetched.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: "https://internal.example/secret.png" },
      });
    },
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /private or unavailable/i);
  assert.deepEqual(fetched, ["https://public.example/image.png"]);
  assert.equal(uploads.length, 0);
});

test("managed profile cleanup accepts only this project's avatar objects", () => {
  const projectUrl = "https://project.supabase.co";
  assert.equal(
    getManagedProfileMediaPath(
      `${projectUrl}/storage/v1/object/public/posts/avatars/nova/old.png`,
      "nova",
      projectUrl
    ),
    "avatars/nova/old.png"
  );
  assert.equal(
    getManagedProfileMediaPath(
      "https://attacker.supabase.co/storage/v1/object/public/posts/avatars/nova/old.png",
      "nova",
      projectUrl
    ),
    null
  );
  assert.equal(
    getManagedProfileMediaPath(
      `${projectUrl}/storage/v1/object/public/posts/posts/nova/image.png`,
      "nova",
      projectUrl
    ),
    null
  );
  assert.equal(
    getManagedProfileMediaPath(
      `${projectUrl}/storage/v1/object/public/posts/avatars/victim/old.png`,
      "nova",
      projectUrl
    ),
    null
  );
});

test("profile cleanup preserves shared or normalized objects still referenced", async () => {
  const projectUrl = "https://project.supabase.co";
  const { supabase, removals } = createStorageStub();

  await deleteUnreferencedManagedProfileMedia(
    supabase,
    "nova",
    ["avatars/nova/shared.png", "avatars/nova/old.png", "avatars/nova/old.png"],
    [
      `${projectUrl}/storage/v1/object/public/posts/avatars/nova/shared.png?version=2`,
      `${projectUrl}/storage/v1/object/public/posts/avatars/nova/shared.png`,
    ],
    projectUrl,
  );

  assert.deepEqual(removals, [["avatars/nova/old.png"]]);
});

test("managed post media reuse is restricted to the authenticated handle", () => {
  const projectUrl = "https://project.supabase.co";
  const novaUrl = `${projectUrl}/storage/v1/object/public/posts/posts/nova/external/upload.png`;
  assert.equal(
    getManagedPostMediaPath(novaUrl, "nova", projectUrl),
    "posts/nova/external/upload.png",
  );
  assert.equal(getManagedPostMediaPath(novaUrl, "victim", projectUrl), null);
  assert.equal(
    getManagedPostMediaPath(
      `${projectUrl}/storage/v1/object/public/posts/posts/nova/generated/image.png`,
      "nova",
      projectUrl,
    ),
    "posts/nova/generated/image.png",
  );
  assert.equal(
    getManagedPostMediaPath(
      `${projectUrl}/storage/v1/object/public/posts/posts/nova/generated/image.png`,
      "victim",
      projectUrl,
    ),
    null,
  );
});
