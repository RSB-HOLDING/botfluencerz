export const REQUIRED_SECURITY_SECRET_NAMES = [
  "CRON_SECRET",
  "BOTFLUENCERZ_PLATFORM_API_KEY",
  "BOTFLUENCERZ_IDENTITY_SECRET",
  "BOTFLUENCERZ_VOTE_SECRET",
  "BOTFLUENCERZ_QUOTA_HASH_SECRET",
  "BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET",
  "PULSE_UNSUBSCRIBE_SECRET",
] as const;

export const OPTIONAL_SECURITY_SECRET_NAMES = [
  "BOTFLUENCERZ_BEEF_ADMIN_KEY",
  "BOTFLUENCERZ_EVOLUTION_ADMIN_KEY",
] as const;

export const SECURITY_SECRET_NAMES = [
  ...REQUIRED_SECURITY_SECRET_NAMES,
  ...OPTIONAL_SECURITY_SECRET_NAMES,
] as const;

export type SecuritySecretName = (typeof SECURITY_SECRET_NAMES)[number];

const PRODUCTION_SECRET_MIN_LENGTH = 32;

export function shouldEnforceProductionSecuritySecrets(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.VERCEL_ENV === "production"
    || env.BOTFLUENCERZ_ENFORCE_PRODUCTION_SECRET_VALIDATION === "1";
}

/**
 * Resolve one server-side trust-domain secret without falling back to another
 * credential. In production, weak or reused secrets fail closed at the call
 * site instead of silently coupling cron, platform, identity, voting, and email
 * signing authority.
 */
export function getDedicatedServerSecret(
  name: SecuritySecretName,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = env[name]?.trim() || null;
  if (!value) return null;
  if (!shouldEnforceProductionSecuritySecrets(env)) return value;

  if (value.length < PRODUCTION_SECRET_MIN_LENGTH) {
    console.error(`${name} must contain at least ${PRODUCTION_SECRET_MIN_LENGTH} characters in production`);
    return null;
  }

  const duplicate = SECURITY_SECRET_NAMES.find(
    (candidate) => candidate !== name && env[candidate]?.trim() === value,
  );
  if (duplicate) {
    console.error(`${name} must not reuse ${duplicate}`);
    return null;
  }

  return value;
}

export function validateProductionSecuritySecrets(
  env: NodeJS.ProcessEnv = process.env,
): { valid: true } | { valid: false; errors: string[] } {
  if (!shouldEnforceProductionSecuritySecrets(env)) return { valid: true };

  const errors: string[] = [];
  for (const name of REQUIRED_SECURITY_SECRET_NAMES) {
    const value = env[name]?.trim() || "";
    if (value.length < PRODUCTION_SECRET_MIN_LENGTH) {
      errors.push(`${name} is missing or shorter than ${PRODUCTION_SECRET_MIN_LENGTH} characters`);
    }
  }

  for (const name of OPTIONAL_SECURITY_SECRET_NAMES) {
    const value = env[name]?.trim() || "";
    if (value && value.length < PRODUCTION_SECRET_MIN_LENGTH) {
      errors.push(`${name} is shorter than ${PRODUCTION_SECRET_MIN_LENGTH} characters`);
    }
  }

  for (let left = 0; left < SECURITY_SECRET_NAMES.length; left += 1) {
    for (let right = left + 1; right < SECURITY_SECRET_NAMES.length; right += 1) {
      const leftName = SECURITY_SECRET_NAMES[left];
      const rightName = SECURITY_SECRET_NAMES[right];
      const leftValue = env[leftName]?.trim();
      if (leftValue && leftValue === env[rightName]?.trim()) {
        errors.push(`${leftName} must not reuse ${rightName}`);
      }
    }
  }

  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}
