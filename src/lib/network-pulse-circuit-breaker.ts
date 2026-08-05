import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type NetworkPulseProviderFailureKind = "quota_exhausted" | "auth_failed" | "rate_limited";

export type NetworkPulseProviderBlockerStatus = {
  status: "blocked";
  kind: NetworkPulseProviderFailureKind;
  provider: string;
  message: string;
  blockedAt: string;
  retryAfter: string;
  providerSignature: string;
};

export class NetworkPulseProviderBlockerError extends Error {
  readonly kind: NetworkPulseProviderFailureKind;
  readonly provider: string;
  readonly providerSignature: string;

  constructor(input: {
    kind: NetworkPulseProviderFailureKind;
    provider: string;
    message: string;
    providerSignature: string;
  }) {
    super(input.message);
    this.name = "NetworkPulseProviderBlockerError";
    this.kind = input.kind;
    this.provider = input.provider;
    this.providerSignature = input.providerSignature;
  }
}

export function buildNetworkPulseStatusPath(env: NodeJS.ProcessEnv = process.env) {
  return env.BOTFLUENCERZ_NETWORK_PULSE_STATUS_PATH
    || join(homedir(), ".config", "botfluencerz", "network-pulse-status.json");
}

export function buildNetworkPulseProviderSignature(input: {
  imageModes: string[];
  openaiImageModel: string;
  openclawImageModel: string;
}) {
  const imageModes = [...new Set(input.imageModes
    .map((mode) => mode.trim().toLowerCase())
    .filter((mode) => mode && mode !== "disabled" && mode !== "none"))];
  return [
    `imageModes=${imageModes.join(",") || "none"}`,
    `openaiImageModel=${input.openaiImageModel.trim()}`,
    `openclawImageModel=${input.openclawImageModel.trim()}`,
  ].join("|");
}

export function classifyNetworkPulseProviderFailure(message: string | null | undefined) {
  const text = String(message || "").toLowerCase();
  if (!text) return null;

  if (
    /\binsufficient_quota\b/.test(text)
    || /\busage_limit_reached\b/.test(text)
    || /\bbilling_hard_limit_reached\b/.test(text)
    || /exceeded your current quota/.test(text)
    || /billing hard limit/.test(text)
    || /\bquota\b.*\b(exceeded|exhausted|insufficient)\b/.test(text)
    || /\b(credit|credits)\b.*\b(exhausted|expired|insufficient)\b/.test(text)
  ) {
    return "quota_exhausted" as const;
  }

  if (
    /\brate_limit_exceeded\b/.test(text)
    || /\b429\b/.test(text)
    || /too many requests/.test(text)
    || /\brate limit\b/.test(text)
  ) {
    return "rate_limited" as const;
  }

  if (
    /\binvalid_api_key\b/.test(text)
    || /\b401\b/.test(text)
    || /\bunauthorized\b/.test(text)
    || /incorrect api key/.test(text)
    || /invalid bearer/.test(text)
  ) {
    return "auth_failed" as const;
  }

  return null;
}

export function readNetworkPulseProviderBlockerStatus(path = buildNetworkPulseStatusPath()) {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<NetworkPulseProviderBlockerStatus>;
    if (parsed.status !== "blocked" || !parsed.kind || !parsed.provider || !parsed.blockedAt) return null;
    return parsed as NetworkPulseProviderBlockerStatus;
  } catch {
    return null;
  }
}

export function writeNetworkPulseProviderBlockerStatus(input: {
  path?: string;
  error: NetworkPulseProviderBlockerError;
  now?: Date;
  cooldownMinutes: number;
}) {
  const now = input.now || new Date();
  const retryAfter = new Date(now.getTime() + input.cooldownMinutes * 60_000);
  const status: NetworkPulseProviderBlockerStatus = {
    status: "blocked",
    kind: input.error.kind,
    provider: input.error.provider,
    message: input.error.message,
    blockedAt: now.toISOString(),
    retryAfter: retryAfter.toISOString(),
    providerSignature: input.error.providerSignature,
  };
  const path = input.path || buildNetworkPulseStatusPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o600 });
  return status;
}

export function shouldSkipNetworkPulseForProviderBlocker(input: {
  status: NetworkPulseProviderBlockerStatus | null;
  now?: Date;
  providerSignature: string;
}) {
  const { status } = input;
  if (!status) return { skip: false as const };
  if (status.providerSignature !== input.providerSignature) return { skip: false as const };

  const retryAt = new Date(status.retryAfter).getTime();
  const now = (input.now || new Date()).getTime();
  if (Number.isNaN(retryAt) || now >= retryAt) return { skip: false as const };

  return {
    skip: true as const,
    reason: `${status.provider} ${status.kind}; retry after ${status.retryAfter}`,
    status,
  };
}
