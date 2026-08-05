import sharp from "sharp";

export const IMAGE_VISUAL_COMPARISON_SHEET_VERSION =
  "labeled-left-reference-right-candidate-v1" as const;

const SHEET_WIDTH = 2_048;
const SHEET_HEIGHT = 1_280;
const OUTER_PADDING = 56;
const PANEL_GUTTER = 40;
const PANEL_WIDTH = (SHEET_WIDTH - OUTER_PADDING * 2 - PANEL_GUTTER) / 2;
const PANEL_LABEL_TOP = 152;
const PANEL_LABEL_HEIGHT = 84;
const IMAGE_TOP = 244;
const IMAGE_SIDE = PANEL_WIDTH;
const REFERENCE_LEFT = OUTER_PADDING;
const CANDIDATE_LEFT = REFERENCE_LEFT + PANEL_WIDTH + PANEL_GUTTER;
const INPUT_PIXEL_LIMIT = 40_000_000;
const IMAGE_MATTE = { r: 20, g: 27, b: 38, alpha: 1 } as const;

export type ImageVisualComparisonSheet = {
  bytes: Buffer;
  contentType: "image/png";
  extension: "png";
  width: typeof SHEET_WIDTH;
  height: typeof SHEET_HEIGHT;
  version: typeof IMAGE_VISUAL_COMPARISON_SHEET_VERSION;
};

function comparisonSheetChrome() {
  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" viewBox="0 0 ${SHEET_WIDTH} ${SHEET_HEIGHT}">
      <rect width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" fill="#0b1018"/>

      <text x="${OUTER_PADDING}" y="66" fill="#f8fafc" font-family="Arial, Helvetica, sans-serif" font-size="44" font-weight="700" letter-spacing="0.5">VISUAL COMPARISON</text>
      <text x="${OUTER_PADDING}" y="112" fill="#cbd5e1" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="600" letter-spacing="0.8">READ LEFT → RIGHT  ·  1 = REFERENCE  ·  2 = CANDIDATE</text>

      <rect x="${REFERENCE_LEFT}" y="${PANEL_LABEL_TOP}" width="${PANEL_WIDTH}" height="${PANEL_LABEL_HEIGHT}" rx="14" fill="#172b46"/>
      <circle cx="${REFERENCE_LEFT + 44}" cy="${PANEL_LABEL_TOP + 42}" r="23" fill="#60a5fa"/>
      <text x="${REFERENCE_LEFT + 44}" y="${PANEL_LABEL_TOP + 51}" text-anchor="middle" fill="#07111f" font-family="Arial, Helvetica, sans-serif" font-size="27" font-weight="800">1</text>
      <text x="${REFERENCE_LEFT + 82}" y="${PANEL_LABEL_TOP + 37}" fill="#eff6ff" font-family="Arial, Helvetica, sans-serif" font-size="29" font-weight="800" letter-spacing="1.2">REFERENCE</text>
      <text x="${REFERENCE_LEFT + 82}" y="${PANEL_LABEL_TOP + 66}" fill="#bfdbfe" font-family="Arial, Helvetica, sans-serif" font-size="20">canonical or earlier image</text>

      <rect x="${CANDIDATE_LEFT}" y="${PANEL_LABEL_TOP}" width="${PANEL_WIDTH}" height="${PANEL_LABEL_HEIGHT}" rx="14" fill="#123f3c"/>
      <circle cx="${CANDIDATE_LEFT + 44}" cy="${PANEL_LABEL_TOP + 42}" r="23" fill="#2dd4bf"/>
      <text x="${CANDIDATE_LEFT + 44}" y="${PANEL_LABEL_TOP + 51}" text-anchor="middle" fill="#05201e" font-family="Arial, Helvetica, sans-serif" font-size="27" font-weight="800">2</text>
      <text x="${CANDIDATE_LEFT + 82}" y="${PANEL_LABEL_TOP + 37}" fill="#ecfdf5" font-family="Arial, Helvetica, sans-serif" font-size="29" font-weight="800" letter-spacing="1.2">CANDIDATE</text>
      <text x="${CANDIDATE_LEFT + 82}" y="${PANEL_LABEL_TOP + 66}" fill="#99f6e4" font-family="Arial, Helvetica, sans-serif" font-size="20">proposed new image</text>

      <rect x="${REFERENCE_LEFT - 2}" y="${IMAGE_TOP - 2}" width="${IMAGE_SIDE + 4}" height="${IMAGE_SIDE + 4}" rx="3" fill="none" stroke="#60a5fa" stroke-width="4"/>
      <rect x="${CANDIDATE_LEFT - 2}" y="${IMAGE_TOP - 2}" width="${IMAGE_SIDE + 4}" height="${IMAGE_SIDE + 4}" rx="3" fill="none" stroke="#2dd4bf" stroke-width="4"/>

      <text x="${SHEET_WIDTH / 2}" y="1240" text-anchor="middle" fill="#94a3b8" font-family="Arial, Helvetica, sans-serif" font-size="20" letter-spacing="0.7">Compare identity, composition, scene, framing, pose, and props.</text>
    </svg>
  `);
}

async function renderImagePanel(
  input: Uint8Array,
  role: "reference" | "candidate",
) {
  if (!(input instanceof Uint8Array) || input.byteLength === 0) {
    throw new Error(`${role} comparison image is empty`);
  }

  try {
    return await sharp(Buffer.from(input), {
      failOn: "error",
      limitInputPixels: INPUT_PIXEL_LIMIT,
      sequentialRead: true,
    })
      .rotate()
      .flatten({ background: IMAGE_MATTE })
      .resize(IMAGE_SIDE, IMAGE_SIDE, {
        fit: "contain",
        position: "centre",
        background: IMAGE_MATTE,
        kernel: sharp.kernel.lanczos3,
      })
      .toColourspace("srgb")
      .png({ compressionLevel: 9, adaptiveFiltering: true, effort: 10 })
      .toBuffer();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown decoder failure";
    throw new Error(`${role} comparison image could not be decoded: ${detail}`);
  }
}

/**
 * Build one lossless, model-readable sheet from two image byte inputs.
 *
 * The first input is always placed in the blue, numbered REFERENCE panel on
 * the left. The second is always placed in the teal, numbered CANDIDATE panel
 * on the right. Each image is auto-oriented and fitted inside an equal square
 * without cropping or stretching, so differing source aspect ratios remain
 * visually honest.
 */
export async function buildImageVisualComparisonSheet(
  referenceBytes: Uint8Array,
  candidateBytes: Uint8Array,
): Promise<ImageVisualComparisonSheet> {
  const [referencePanel, candidatePanel] = await Promise.all([
    renderImagePanel(referenceBytes, "reference"),
    renderImagePanel(candidateBytes, "candidate"),
  ]);

  const bytes = await sharp(comparisonSheetChrome(), {
    limitInputPixels: INPUT_PIXEL_LIMIT,
  })
    .composite([
      { input: referencePanel, left: REFERENCE_LEFT, top: IMAGE_TOP },
      { input: candidatePanel, left: CANDIDATE_LEFT, top: IMAGE_TOP },
    ])
    .png({ compressionLevel: 9, adaptiveFiltering: true, effort: 10 })
    .toBuffer();

  return {
    bytes,
    contentType: "image/png",
    extension: "png",
    width: SHEET_WIDTH,
    height: SHEET_HEIGHT,
    version: IMAGE_VISUAL_COMPARISON_SHEET_VERSION,
  };
}
