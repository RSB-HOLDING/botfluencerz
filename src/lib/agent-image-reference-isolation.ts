import sharp from "sharp";

export const IDENTITY_REFERENCE_ISOLATION_VERSION =
  "attention-subject-crop-v1" as const;

export type IsolatedCanonicalIdentityReference = {
  bytes: Buffer;
  contentType: "image/jpeg";
  extension: "jpg";
  version: typeof IDENTITY_REFERENCE_ISOLATION_VERSION;
};

/**
 * Attenuate an introduction image's wider scene/prop composition before it is
 * sent to an image-edit model. This is deliberately a lossless-in-spirit crop,
 * not semantic background removal: inventing an extracted subject here could
 * itself change a canonical character. The canonical bytes remain untouched
 * and the final candidate is always checked against that full original; this
 * derivative is generation input only and can never establish identity.
 *
 * A saliency-aware 4:5 crop first discards peripheral scene/prop layout, then
 * a centered vertical crop removes the introduction's top/bottom staging. The
 * resulting square keeps the primary subject while making it harder for the
 * model to treat the full intro photograph as a canvas. Final identity and
 * composition validators fail closed if the crop omitted a defining feature.
 */
export async function isolateCanonicalIdentityReference(
  canonicalBytes: Uint8Array,
): Promise<IsolatedCanonicalIdentityReference> {
  if (canonicalBytes.byteLength < 128) {
    throw new Error("canonical identity reference is too small");
  }

  const input = Buffer.from(canonicalBytes);
  const metadata = await sharp(input, { limitInputPixels: 40_000_000 })
    .rotate()
    .metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error("canonical identity reference dimensions are unavailable");
  }

  const width = 768;
  const portraitHeight = 960;
  const cropTop = (portraitHeight - width) / 2;
  const bytes = await sharp(input, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(width, portraitHeight, {
      fit: "cover",
      position: sharp.strategy.attention,
    })
    .extract({ left: 0, top: cropTop, width, height: width })
    .flatten({ background: { r: 112, g: 112, b: 112 } })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();

  if (bytes.byteLength < 128) {
    throw new Error("isolated identity reference is too small");
  }
  return {
    bytes,
    contentType: "image/jpeg",
    extension: "jpg",
    version: IDENTITY_REFERENCE_ISOLATION_VERSION,
  };
}
