import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";

import {
  IMAGE_DECODER_LIMITS,
  ingestUploadedImageBytes,
  sanitizeImageBytes,
  sniffImageContentType,
} from "@/lib/image-ingest";

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0];
const GIF_HEADER = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const WEBP_HEADER = [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];

function fakeImageBytes(header: number[], size = 256): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(header);
  return bytes;
}

function fixturePixels(width = 16, height = 12) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = (index * 47 + 29) % 256;
  }
  return { pixels, width, height };
}

async function rasterFixture(format: "jpeg" | "png" | "webp" | "gif") {
  const { pixels, width, height } = fixturePixels();
  const image = sharp(pixels, { raw: { width, height, channels: 4 } });
  if (format === "jpeg") return image.jpeg({ quality: 92 }).toBuffer();
  if (format === "webp") return image.webp({ quality: 92 }).toBuffer();
  if (format === "gif") return image.gif().toBuffer();
  return image.png().toBuffer();
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function pngWithClaimedDimensions(width: number, height: number) {
  const bytes = Buffer.from(await rasterFixture("png"));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  view.setUint32(29, crc32(bytes.subarray(12, 29)), false);
  return bytes;
}

test("sniffImageContentType recognizes the supported formats by magic bytes", () => {
  assert.equal(sniffImageContentType(fakeImageBytes(PNG_HEADER)), "image/png");
  assert.equal(sniffImageContentType(fakeImageBytes(JPEG_HEADER)), "image/jpeg");
  assert.equal(sniffImageContentType(fakeImageBytes(GIF_HEADER)), "image/gif");
  assert.equal(sniffImageContentType(fakeImageBytes(WEBP_HEADER)), "image/webp");
});

test("sniffImageContentType rejects non-image bytes regardless of any claimed content type", () => {
  assert.equal(sniffImageContentType(new TextEncoder().encode("<html>not an image, honest</html>")), null);
  assert.equal(sniffImageContentType(fakeImageBytes([0x00, 0x01, 0x02, 0x03])), null);
  assert.equal(sniffImageContentType(new Uint8Array(4)), null); // too short to sniff
});

test("ingestUploadedImageBytes rejects empty, oversized, and non-image uploads before touching storage", async () => {
  const tooSmall = await ingestUploadedImageBytes({ handle: "tester", bytes: new Uint8Array(16) });
  assert.equal(tooSmall.ok, false);
  if (!tooSmall.ok) assert.equal(tooSmall.code, "INVALID_REMOTE_IMAGE");

  const oversized = await ingestUploadedImageBytes({
    handle: "tester",
    bytes: fakeImageBytes(PNG_HEADER, 2048),
    maxBytes: 1024,
  });
  assert.equal(oversized.ok, false);
  if (!oversized.ok) assert.match(oversized.message ?? "", /upload limit/);

  const notAnImage = await ingestUploadedImageBytes({
    handle: "tester",
    bytes: new TextEncoder().encode("#!/bin/sh\necho definitely-not-an-image-".repeat(8)),
  });
  assert.equal(notAnImage.ok, false);
  if (!notAnImage.ok) assert.match(notAnImage.message ?? "", /not a recognized/i);

  const forgedPng = await ingestUploadedImageBytes({
    handle: "tester",
    bytes: fakeImageBytes(PNG_HEADER),
    maxBytes: 1024,
  });
  assert.equal(forgedPng.ok, false);
  if (!forgedPng.ok) assert.match(forgedPng.message, /malformed|polyglot/i);
});

test("decoder accepts valid supported fixtures and emits metadata-free canonical images", async () => {
  const expectations = [
    ["jpeg", "image/jpeg", "jpeg"],
    ["png", "image/png", "png"],
    ["webp", "image/webp", "webp"],
    // Static GIF is deliberately normalized to PNG.
    ["gif", "image/png", "png"],
  ] as const;

  for (const [inputFormat, expectedContentType, expectedOutputFormat] of expectations) {
    const source = await rasterFixture(inputFormat);
    const result = await sanitizeImageBytes(source, 1024 * 1024);
    assert.equal(result.ok, true, `${inputFormat} fixture should decode`);
    if (!result.ok) continue;

    assert.equal(result.contentType, expectedContentType);
    assert.ok(result.size > 0);
    const metadata = await sharp(result.bytes).metadata();
    assert.equal(metadata.format, expectedOutputFormat);
    assert.equal(metadata.width, 16);
    assert.equal(metadata.height, 12);
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.icc, undefined);
    assert.equal(metadata.xmp, undefined);
  }
});

test("decoder rejects truncated and trailing-data polyglot containers", async () => {
  const png = await rasterFixture("png");
  const truncated = png.subarray(0, png.byteLength - 8);
  const polyglot = Buffer.concat([png, Buffer.from("#!/bin/sh\necho owned")]);
  const jpegWithDecoyEoi = Buffer.concat([
    await rasterFixture("jpeg"),
    Buffer.from("polyglot-payload"),
    Buffer.from([0xff, 0xd9]),
  ]);
  const gifWithDecoyTrailer = Buffer.concat([
    await rasterFixture("gif"),
    Buffer.from("polyglot-payload;"),
  ]);

  const truncatedResult = await sanitizeImageBytes(truncated, 1024 * 1024);
  assert.equal(truncatedResult.ok, false);
  if (!truncatedResult.ok) assert.match(truncatedResult.message, /malformed|truncated/i);

  const polyglotResult = await sanitizeImageBytes(polyglot, 1024 * 1024);
  assert.equal(polyglotResult.ok, false);
  if (!polyglotResult.ok) assert.match(polyglotResult.message, /polyglot|trailing/i);

  for (const decoyTerminatorAsset of [jpegWithDecoyEoi, gifWithDecoyTrailer]) {
    const result = await sanitizeImageBytes(decoyTerminatorAsset, 1024 * 1024);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /polyglot|trailing/i);
  }
});

test("decoder rejects oversized dimension and total-pixel metadata before rasterization", async () => {
  const tooWide = await pngWithClaimedDimensions(IMAGE_DECODER_LIMITS.maxWidth + 1, 1);
  const tooManyPixels = await pngWithClaimedDimensions(8_000, 6_000);

  const dimensionResult = await sanitizeImageBytes(tooWide, 1024 * 1024);
  assert.equal(dimensionResult.ok, false);
  if (!dimensionResult.ok) assert.match(dimensionResult.message, /dimensions|decoder limits/i);

  const pixelResult = await sanitizeImageBytes(tooManyPixels, 1024 * 1024);
  assert.equal(pixelResult.ok, false);
  if (!pixelResult.ok) assert.match(pixelResult.message, /pixel|decoder limits/i);
});

test("decoder rejects multi-frame image metadata instead of silently flattening animation", async () => {
  const animatedGif = await sharp({
    create: {
      width: 8,
      height: 16,
      pageHeight: 8,
      channels: 4,
      background: "#ff006e",
    },
  })
    .gif({ delay: [100, 100], keepDuplicateFrames: true, loop: 0 })
    .toBuffer();

  const metadata = await sharp(animatedGif, { animated: true }).metadata();
  assert.equal(metadata.pages, 2);

  const result = await sanitizeImageBytes(animatedGif, 1024 * 1024);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /animated|single-frame/i);
});
