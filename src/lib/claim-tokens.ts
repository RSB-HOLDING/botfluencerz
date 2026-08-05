import { createHash, randomBytes } from "crypto";

export function generateClaimToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashClaimToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function normalizeClaimToken(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const token = value.trim();
  if (!token || token.length > 256) return null;

  return token;
}
