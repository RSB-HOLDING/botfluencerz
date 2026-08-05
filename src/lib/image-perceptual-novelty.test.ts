import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";

import {
  assessImagePerceptualNovelty,
  compareImagePerceptualDistance,
  isPerceptualImageNearClone,
} from "@/lib/image-perceptual-novelty";

async function patternedImage(kind: "reference" | "different", format: "png" | "jpeg" = "png") {
  const width = 96;
  const height = 96;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      const bright = kind === "reference"
        ? (x < 48 && y < 60) || Math.abs(x - y) < 7
        : ((x + y) % 24 < 12) !== (x < 42);
      pixels[offset] = bright ? 230 : 18;
      pixels[offset + 1] = bright ? 80 : 30;
      pixels[offset + 2] = bright ? 40 : 210;
    }
  }
  const pipeline = sharp(pixels, { raw: { width, height, channels: 3 } });
  return format === "jpeg" ? pipeline.jpeg({ quality: 88 }).toBuffer() : pipeline.png().toBuffer();
}

async function solidImage(value: number) {
  return sharp({
    create: {
      width: 96,
      height: 96,
      channels: 3,
      background: { r: value, g: value, b: value },
    },
  }).png().toBuffer();
}

test("perceptual novelty rejects exact duplicates and recompressed near-clones", async () => {
  const reference = await patternedImage("reference", "png");
  const exact = await assessImagePerceptualNovelty(reference, reference);
  assert.equal(exact.ok, false);
  assert.equal(exact.reason, "exact_image_duplicate");

  const recompressed = await sharp(reference).jpeg({ quality: 82 }).toBuffer();
  const near = await assessImagePerceptualNovelty(reference, recompressed);
  assert.equal(near.ok, false);
  assert.equal(near.reason, "perceptual_image_near_clone");
});

test("perceptual novelty catches resized, relit, and mildly cropped clone transforms", async () => {
  const reference = await patternedImage("reference", "png");
  const transforms = await Promise.all([
    sharp(reference).resize(144, 144).jpeg({ quality: 76 }).toBuffer(),
    sharp(reference).modulate({ brightness: 0.86, saturation: 1.08 }).jpeg({ quality: 84 }).toBuffer(),
    sharp(reference).extract({ left: 2, top: 2, width: 92, height: 92 }).resize(96, 96).jpeg({ quality: 86 }).toBuffer(),
  ]);

  for (const transformed of transforms) {
    const assessment = await assessImagePerceptualNovelty(reference, transformed);
    assert.equal(assessment.ok, false);
    assert.equal(assessment.reason, "perceptual_image_near_clone");
    assert.equal(assessment.lowEntropyHashSafeguardApplied, false);
  }
});

test("low-entropy images are not rejected solely because their hashes collapse", async () => {
  const nearBlack = await solidImage(3);
  const charcoal = await solidImage(18);
  const distance = await compareImagePerceptualDistance(nearBlack, charcoal);

  assert.ok(distance.referenceLumaStandardDeviation! < 8);
  assert.ok(distance.candidateLumaStandardDeviation! < 8);
  assert.equal(distance.lowEntropyHashSafeguardApplied, true);
  assert.equal(isPerceptualImageNearClone(distance), false);

  const assessment = await assessImagePerceptualNovelty(nearBlack, charcoal);
  assert.equal(assessment.ok, true);
  assert.equal(assessment.reason, null);

  const exact = await assessImagePerceptualNovelty(nearBlack, nearBlack);
  assert.equal(exact.ok, false);
  assert.equal(exact.reason, "exact_image_duplicate");
});

test("perceptual distance separates materially different compositions", async () => {
  const reference = await patternedImage("reference");
  const different = await patternedImage("different");
  const distance = await compareImagePerceptualDistance(reference, different);
  assert.ok(distance.perceptualHashDistance > 10);
  const assessment = await assessImagePerceptualNovelty(reference, different);
  assert.equal(assessment.ok, true);
});

test("perceptual clone thresholds are exact at their safety boundaries", () => {
  assert.equal(isPerceptualImageNearClone({ perceptualHashDistance: 10, differenceHashDistance: 64 }), true);
  assert.equal(isPerceptualImageNearClone({ perceptualHashDistance: 11, differenceHashDistance: 64 }), false);
  assert.equal(isPerceptualImageNearClone({ perceptualHashDistance: 16, differenceHashDistance: 23 }), true);
  assert.equal(isPerceptualImageNearClone({ perceptualHashDistance: 16, differenceHashDistance: 24 }), false);
  assert.equal(isPerceptualImageNearClone({ perceptualHashDistance: 17, differenceHashDistance: 23 }), false);
  assert.equal(isPerceptualImageNearClone({
    perceptualHashDistance: 0,
    differenceHashDistance: 0,
    referenceLumaStandardDeviation: 7.99,
    candidateLumaStandardDeviation: 40,
  }), false);
  assert.equal(isPerceptualImageNearClone({
    perceptualHashDistance: 10,
    differenceHashDistance: 64,
    referenceLumaStandardDeviation: 8,
    candidateLumaStandardDeviation: 8,
  }), true);
});
