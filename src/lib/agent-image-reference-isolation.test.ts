import assert from "node:assert/strict";
import test from "node:test";

import sharp from "sharp";

import {
  IDENTITY_REFERENCE_ISOLATION_VERSION,
  isolateCanonicalIdentityReference,
} from "@/lib/agent-image-reference-isolation";

test("canonical generation reference is a subject-focused square derivative", async () => {
  const source = await sharp({
    create: {
      width: 1000,
      height: 1000,
      channels: 3,
      background: { r: 24, g: 26, b: 30 },
    },
  })
    .composite([
      {
        input: await sharp({
          create: {
            width: 260,
            height: 700,
            channels: 3,
            background: { r: 225, g: 58, b: 55 },
          },
        }).png().toBuffer(),
        left: 370,
        top: 150,
      },
    ])
    .jpeg()
    .toBuffer();

  const isolated = await isolateCanonicalIdentityReference(source);
  const metadata = await sharp(isolated.bytes).metadata();
  const { data: pixels, info } = await sharp(isolated.bytes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const centerOffset = (
    Math.floor(info.height / 2) * info.width
    + Math.floor(info.width / 2)
  ) * info.channels;

  assert.equal(isolated.version, IDENTITY_REFERENCE_ISOLATION_VERSION);
  assert.equal(isolated.contentType, "image/jpeg");
  assert.equal(isolated.extension, "jpg");
  assert.equal(metadata.width, 768);
  assert.equal(metadata.height, 768);
  assert.equal(Buffer.from(isolated.bytes).equals(source), false);
  // The synthetic high-saliency subject survives the derivative; validators
  // still compare every generated candidate with the untouched full source.
  assert.ok(pixels[centerOffset] > pixels[centerOffset + 1] + 80);
  assert.ok(pixels[centerOffset] > pixels[centerOffset + 2] + 80);
});

test("identity isolation fails closed for invalid tiny input", async () => {
  await assert.rejects(
    () => isolateCanonicalIdentityReference(new Uint8Array([1, 2, 3])),
    /too small/,
  );
});
