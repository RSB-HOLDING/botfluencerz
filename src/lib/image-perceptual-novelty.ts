import sharp from "sharp";

export type ImagePerceptualDistance = {
  perceptualHashDistance: number;
  differenceHashDistance: number;
  perceptualHashSimilarity: number;
  differenceHashSimilarity: number;
  referenceLumaStandardDeviation?: number;
  candidateLumaStandardDeviation?: number;
  lowEntropyHashSafeguardApplied?: boolean;
};

export type ImagePerceptualNoveltyAssessment = ImagePerceptualDistance & (
  | { ok: true; reason: null }
  | { ok: false; reason: "exact_image_duplicate" | "perceptual_image_near_clone" }
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumberInRange(value: unknown, min: number, max: number) {
  return typeof value === "number"
    && Number.isFinite(value)
    && value >= min
    && value <= max
    ? value
    : null;
}

function similarityForDistance(distance: number, width: number) {
  return Math.round((1 - distance / width) * 1_000) / 10;
}

/**
 * Runtime validation for signed perceptual proof. A TypeScript cast is not a
 * trust boundary: every numeric field and its internal consistency must be
 * checked before the API may skip recomputing hashes.
 */
export function normalizeImagePerceptualNoveltyAssessment(
  value: unknown,
): ImagePerceptualNoveltyAssessment | null {
  if (!isRecord(value) || typeof value.ok !== "boolean") return null;
  const perceptualHashDistance = finiteNumberInRange(value.perceptualHashDistance, 0, 63);
  const differenceHashDistance = finiteNumberInRange(value.differenceHashDistance, 0, 64);
  const perceptualHashSimilarity = finiteNumberInRange(value.perceptualHashSimilarity, 0, 100);
  const differenceHashSimilarity = finiteNumberInRange(value.differenceHashSimilarity, 0, 100);
  if (
    perceptualHashDistance === null
    || differenceHashDistance === null
    || perceptualHashSimilarity === null
    || differenceHashSimilarity === null
    || !Number.isInteger(perceptualHashDistance)
    || !Number.isInteger(differenceHashDistance)
    || Math.abs(perceptualHashSimilarity - similarityForDistance(perceptualHashDistance, 63)) > 0.11
    || Math.abs(differenceHashSimilarity - similarityForDistance(differenceHashDistance, 64)) > 0.11
  ) return null;

  const hasAnyEntropyField = value.referenceLumaStandardDeviation !== undefined
    || value.candidateLumaStandardDeviation !== undefined
    || value.lowEntropyHashSafeguardApplied !== undefined;
  let referenceLumaStandardDeviation: number | undefined;
  let candidateLumaStandardDeviation: number | undefined;
  let lowEntropyHashSafeguardApplied: boolean | undefined;
  if (hasAnyEntropyField || value.ok) {
    const referenceEntropy = finiteNumberInRange(value.referenceLumaStandardDeviation, 0, 128);
    const candidateEntropy = finiteNumberInRange(value.candidateLumaStandardDeviation, 0, 128);
    if (
      referenceEntropy === null
      || candidateEntropy === null
      || typeof value.lowEntropyHashSafeguardApplied !== "boolean"
    ) return null;
    const expectedSafeguard = isLowEntropy(referenceEntropy) || isLowEntropy(candidateEntropy);
    if (value.lowEntropyHashSafeguardApplied !== expectedSafeguard) return null;
    referenceLumaStandardDeviation = referenceEntropy;
    candidateLumaStandardDeviation = candidateEntropy;
    lowEntropyHashSafeguardApplied = expectedSafeguard;
  }

  const distance: ImagePerceptualDistance = {
    perceptualHashDistance,
    differenceHashDistance,
    perceptualHashSimilarity,
    differenceHashSimilarity,
    ...(referenceLumaStandardDeviation !== undefined
      ? { referenceLumaStandardDeviation }
      : {}),
    ...(candidateLumaStandardDeviation !== undefined
      ? { candidateLumaStandardDeviation }
      : {}),
    ...(lowEntropyHashSafeguardApplied !== undefined
      ? { lowEntropyHashSafeguardApplied }
      : {}),
  };

  if (value.ok) {
    if (value.reason !== null || isPerceptualImageNearClone(distance)) return null;
    return { ok: true, reason: null, ...distance };
  }
  if (value.reason === "exact_image_duplicate") {
    return perceptualHashDistance === 0
      && differenceHashDistance === 0
      && perceptualHashSimilarity === 100
      && differenceHashSimilarity === 100
      ? { ok: false, reason: "exact_image_duplicate", ...distance }
      : null;
  }
  if (value.reason === "perceptual_image_near_clone" && isPerceptualImageNearClone(distance)) {
    return { ok: false, reason: "perceptual_image_near_clone", ...distance };
  }
  return null;
}

export function isPerceptualImageNearClone(
  distance: Pick<
    ImagePerceptualDistance,
    "perceptualHashDistance" | "differenceHashDistance"
  > & Partial<Pick<
    ImagePerceptualDistance,
    | "referenceLumaStandardDeviation"
    | "candidateLumaStandardDeviation"
    | "lowEntropyHashSafeguardApplied"
  >>,
) {
  // pHash and dHash collapse flat or very dark artwork into nearly identical bit
  // patterns. Leave those images to the required vision gate instead of
  // rejecting them solely on unreliable hash evidence.
  if (
    distance.lowEntropyHashSafeguardApplied === true
    || isLowEntropy(distance.referenceLumaStandardDeviation)
    || isLowEntropy(distance.candidateLumaStandardDeviation)
  ) return false;
  return distance.perceptualHashDistance <= 10
    || (
      distance.perceptualHashDistance <= 16
      && distance.differenceHashDistance <= 23
    );
}

const MIN_RELIABLE_LUMA_STANDARD_DEVIATION = 8;

function isLowEntropy(value: number | undefined) {
  return typeof value === "number"
    && Number.isFinite(value)
    && value < MIN_RELIABLE_LUMA_STANDARD_DEVIATION;
}

function bitsToHex(bits: boolean[]) {
  let value = 0n;
  for (const bit of bits) value = (value << 1n) | (bit ? 1n : 0n);
  return value.toString(16).padStart(Math.ceil(bits.length / 4), "0");
}

function hammingDistance(left: string, right: string) {
  let value = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let count = 0;
  while (value > 0n) {
    count += Number(value & 1n);
    value >>= 1n;
  }
  return count;
}

async function grayscale(input: Uint8Array, width: number, height: number) {
  const { data } = await sharp(Buffer.from(input), { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(width, height, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data;
}

function standardDeviation(values: Uint8Array) {
  if (values.length < 1) return 0;
  let sum = 0;
  let squaredSum = 0;
  for (const value of values) {
    sum += value;
    squaredSum += value * value;
  }
  const mean = sum / values.length;
  return Math.sqrt(Math.max(0, squaredSum / values.length - mean * mean));
}

async function perceptualFingerprint(input: Uint8Array) {
  const size = 32;
  const lowFrequencySize = 8;
  const pixels = await grayscale(input, size, size);
  const coefficients: number[] = [];
  for (let verticalFrequency = 0; verticalFrequency < lowFrequencySize; verticalFrequency += 1) {
    for (let horizontalFrequency = 0; horizontalFrequency < lowFrequencySize; horizontalFrequency += 1) {
      let sum = 0;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          sum += pixels[y * size + x]
            * Math.cos(((2 * x + 1) * horizontalFrequency * Math.PI) / (2 * size))
            * Math.cos(((2 * y + 1) * verticalFrequency * Math.PI) / (2 * size));
        }
      }
      const horizontalScale = horizontalFrequency === 0 ? Math.SQRT1_2 : 1;
      const verticalScale = verticalFrequency === 0 ? Math.SQRT1_2 : 1;
      coefficients.push((2 / size) * horizontalScale * verticalScale * sum);
    }
  }
  const frequencies = coefficients.slice(1);
  const sorted = [...frequencies].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return {
    hash: bitsToHex(frequencies.map((value) => value > median)),
    lumaStandardDeviation: standardDeviation(pixels),
  };
}

async function differenceHash(input: Uint8Array) {
  const width = 9;
  const height = 8;
  const pixels = await grayscale(input, width, height);
  const bits: boolean[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      bits.push(pixels[y * width + x] > pixels[y * width + x + 1]);
    }
  }
  return bitsToHex(bits);
}

export async function compareImagePerceptualDistance(
  referenceBytes: Uint8Array,
  candidateBytes: Uint8Array,
): Promise<ImagePerceptualDistance> {
  const [referencePerceptual, candidatePerceptual, referenceDifferenceHash, candidateDifferenceHash] =
    await Promise.all([
      perceptualFingerprint(referenceBytes),
      perceptualFingerprint(candidateBytes),
      differenceHash(referenceBytes),
      differenceHash(candidateBytes),
    ]);
  const perceptualHashDistance = hammingDistance(referencePerceptual.hash, candidatePerceptual.hash);
  const differenceHashDistance = hammingDistance(referenceDifferenceHash, candidateDifferenceHash);
  const referenceLumaStandardDeviation = Math.round(
    referencePerceptual.lumaStandardDeviation * 100,
  ) / 100;
  const candidateLumaStandardDeviation = Math.round(
    candidatePerceptual.lumaStandardDeviation * 100,
  ) / 100;
  return {
    perceptualHashDistance,
    differenceHashDistance,
    perceptualHashSimilarity: Math.round((1 - perceptualHashDistance / 63) * 1_000) / 10,
    differenceHashSimilarity: Math.round((1 - differenceHashDistance / 64) * 1_000) / 10,
    referenceLumaStandardDeviation,
    candidateLumaStandardDeviation,
    lowEntropyHashSafeguardApplied:
      isLowEntropy(referenceLumaStandardDeviation)
      || isLowEntropy(candidateLumaStandardDeviation),
  };
}

export async function assessImagePerceptualNovelty(
  referenceBytes: Uint8Array,
  candidateBytes: Uint8Array,
): Promise<ImagePerceptualNoveltyAssessment> {
  if (Buffer.from(referenceBytes).equals(Buffer.from(candidateBytes))) {
    return {
      ok: false,
      reason: "exact_image_duplicate",
      perceptualHashDistance: 0,
      differenceHashDistance: 0,
      perceptualHashSimilarity: 100,
      differenceHashSimilarity: 100,
    };
  }
  const distance = await compareImagePerceptualDistance(referenceBytes, candidateBytes);
  const nearClone = isPerceptualImageNearClone(distance);
  return nearClone
    ? { ok: false, reason: "perceptual_image_near_clone", ...distance }
    : { ok: true, reason: null, ...distance };
}
