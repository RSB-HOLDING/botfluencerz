import assert from "node:assert/strict";
import test from "node:test";

import sharp from "sharp";

import {
  buildImageVisualComparisonSheet,
  IMAGE_VISUAL_COMPARISON_SHEET_VERSION,
} from "@/lib/image-visual-comparison-sheet";

async function solidImage(
  width: number,
  height: number,
  background: { r: number; g: number; b: number },
) {
  return sharp({
    create: { width, height, channels: 3, background },
  }).png().toBuffer();
}

function matchingPixelBounds(
  pixels: Buffer,
  info: { width: number; height: number; channels: number },
  matches: (red: number, green: number, blue: number) => boolean,
) {
  let left = info.width;
  let right = -1;
  let top = info.height;
  let bottom = -1;

  // Image panels begin below the fixed 244 px sheet chrome. Ignoring the
  // labels makes the assertion independent of font rendering and accent ink.
  for (let y = 244; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * info.channels;
      if (!matches(pixels[offset], pixels[offset + 1], pixels[offset + 2])) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }

  assert.ok(right >= left && bottom >= top, "expected color was present in the sheet");
  return { left, right, top, bottom, width: right - left + 1, height: bottom - top + 1 };
}

test("comparison sheet labels reference left, candidate right, and preserves both aspect ratios", async () => {
  const reference = await solidImage(400, 100, { r: 240, g: 20, b: 20 });
  const candidate = await solidImage(100, 400, { r: 20, g: 20, b: 240 });

  const result = await buildImageVisualComparisonSheet(reference, candidate);
  const metadata = await sharp(result.bytes).metadata();
  const { data: pixels, info } = await sharp(result.bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  assert.equal(result.version, IMAGE_VISUAL_COMPARISON_SHEET_VERSION);
  assert.equal(result.contentType, "image/png");
  assert.equal(result.extension, "png");
  assert.equal(result.width, 2_048);
  assert.equal(result.height, 1_280);
  assert.equal(metadata.format, "png");
  assert.equal(metadata.width, result.width);
  assert.equal(metadata.height, result.height);

  const redReference = matchingPixelBounds(
    pixels,
    info,
    (red, green, blue) => red > 220 && green < 50 && blue < 50,
  );
  const blueCandidate = matchingPixelBounds(
    pixels,
    info,
    (red, green, blue) => blue > 220 && red < 50 && green < 50,
  );

  assert.ok(redReference.right < result.width / 2, "reference bytes stay in the left panel");
  assert.ok(blueCandidate.left > result.width / 2, "candidate bytes stay in the right panel");
  assert.ok(Math.abs(redReference.width / redReference.height - 4) < 0.03);
  assert.ok(Math.abs(blueCandidate.width / blueCandidate.height - 0.25) < 0.03);
  assert.ok(redReference.height < 300, "wide reference is letterboxed instead of cropped");
  assert.ok(blueCandidate.width < 300, "tall candidate is pillarboxed instead of cropped");
});

test("comparison sheet applies EXIF orientation before fitting", async () => {
  const storedLandscapeWithPortraitOrientation = await sharp({
    create: {
      width: 400,
      height: 100,
      channels: 3,
      background: { r: 240, g: 20, b: 20 },
    },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const candidate = await solidImage(100, 100, { r: 20, g: 20, b: 240 });

  const result = await buildImageVisualComparisonSheet(
    storedLandscapeWithPortraitOrientation,
    candidate,
  );
  const { data: pixels, info } = await sharp(result.bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const redReference = matchingPixelBounds(
    pixels,
    info,
    (red, green, blue) => red > 210 && green < 70 && blue < 70,
  );

  assert.ok(redReference.height > redReference.width * 3.9);
});

test("comparison sheet reports which ordered input failed to decode", async () => {
  const valid = await solidImage(8, 8, { r: 20, g: 20, b: 240 });

  await assert.rejects(
    () => buildImageVisualComparisonSheet(new Uint8Array([1, 2, 3]), valid),
    /reference comparison image could not be decoded/,
  );
  await assert.rejects(
    () => buildImageVisualComparisonSheet(valid, new Uint8Array()),
    /candidate comparison image is empty/,
  );
});
