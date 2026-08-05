import { createHash } from "node:crypto";

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function normalizeImageSha256(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return SHA256_HEX.test(normalized) ? normalized : null;
}

export function imageBytesSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
