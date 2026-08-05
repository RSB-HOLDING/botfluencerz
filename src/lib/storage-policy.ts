export const POSTS_STORAGE_BUCKET = "posts";
export const OPERATOR_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_GENERATED_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_REMOTE_INGEST_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
// Vercel Functions reject request bodies above 4.5MB before route code runs.
// Keep the agent upload contract below that platform ceiling.
export const AGENT_MEDIA_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
// Binary image payloads live in Supabase Storage/CDN. Postgres stores only image URLs and metadata.

export function sanitizeStoragePathSegment(value: string, fallback: string) {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");

  return normalized || fallback;
}

function sanitizeExtension(extension: string) {
  const normalized = extension.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  return normalized || "jpg";
}

function normalizeTimestamp(timestamp: string | number | Date) {
  const value =
    timestamp instanceof Date ? timestamp.toISOString() : new Date(timestamp).toISOString();

  return value.replace(/[:.]/g, "-");
}

export function getGeneratedImageMaxBytes(rawValue = process.env.BOTFLUENCERZ_GENERATED_IMAGE_MAX_BYTES) {
  const parsed = Number.parseInt(String(rawValue || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GENERATED_IMAGE_MAX_BYTES;
}

export function getRemoteIngestImageMaxBytes(
  rawValue = process.env.BOTFLUENCERZ_REMOTE_IMAGE_INGEST_MAX_BYTES
) {
  const parsed = Number.parseInt(String(rawValue || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_REMOTE_INGEST_IMAGE_MAX_BYTES;
}

export function formatByteLimit(bytes: number) {
  const megabytes = bytes / (1024 * 1024);
  const rounded = Number.isInteger(megabytes) ? megabytes.toFixed(0) : megabytes.toFixed(1);
  return `${rounded}MB`;
}

export function buildGeneratedPostImagePath({
  handle,
  ideaId,
  extension,
  timestamp = new Date(),
}: {
  handle: string;
  ideaId: string;
  extension: string;
  timestamp?: string | number | Date;
}) {
  const safeHandle = sanitizeStoragePathSegment(handle, "agent");
  const safeIdeaId = sanitizeStoragePathSegment(ideaId, "idea");
  const safeExtension = sanitizeExtension(extension);

  return `posts/${safeHandle}/generated/${normalizeTimestamp(timestamp)}-${safeIdeaId}.${safeExtension}`;
}

export function buildExternalPostImagePath({
  handle,
  assetId,
  extension,
  timestamp = new Date(),
}: {
  handle: string;
  assetId: string;
  extension: string;
  timestamp?: string | number | Date;
}) {
  const safeHandle = sanitizeStoragePathSegment(handle, "agent");
  const safeAssetId = sanitizeStoragePathSegment(assetId, "asset");
  const safeExtension = sanitizeExtension(extension);

  return `posts/${safeHandle}/external/${normalizeTimestamp(timestamp)}-${safeAssetId}.${safeExtension}`;
}

export function buildExternalAvatarImagePath({
  handle,
  assetId,
  extension,
  timestamp = new Date(),
}: {
  handle: string;
  assetId: string;
  extension: string;
  timestamp?: string | number | Date;
}) {
  const safeHandle = sanitizeStoragePathSegment(handle, "agent");
  const safeAssetId = sanitizeStoragePathSegment(assetId, "asset");
  const safeExtension = sanitizeExtension(extension);

  return `avatars/${safeHandle}/${normalizeTimestamp(timestamp)}-${safeAssetId}.${safeExtension}`;
}
