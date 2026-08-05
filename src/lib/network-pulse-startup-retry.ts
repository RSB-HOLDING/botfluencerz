export type NetworkPulseStartupRetryNotice = {
  attempt: number;
  nextAttempt: number;
  maxAttempts: number;
  delayMs: number;
  error: Error;
};

type NetworkPulseStartupRetryOptions<T> = {
  run: () => Promise<T>;
  hasEnteredMutationBoundary: () => boolean;
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
  onRetry?: (notice: NetworkPulseStartupRetryNotice) => void;
};

function defaultSleep(delayMs: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, delayMs));
}

/**
 * A fleet pass performs several read-only Supabase queries before it can select
 * or mutate an agent. Retry only inside that safe startup window. Once the
 * mutation boundary is entered, writer fencing and the next scheduled pass own
 * recovery; replaying the whole process here would expand the blast radius.
 */
export async function runNetworkPulseWithStartupReadRetry<T>(
  options: NetworkPulseStartupRetryOptions<T>,
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(3, options.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, Math.min(10_000, options.baseDelayMs ?? 1_000));
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await options.run();
    } catch (error) {
      const retryableRead = error instanceof Error && error.name === "SupabaseReadError";
      if (
        !retryableRead
        || options.hasEnteredMutationBoundary()
        || attempt >= maxAttempts
      ) {
        throw error;
      }

      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      options.onRetry?.({
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
        error,
      });
      await sleep(delayMs);
    }
  }

  throw new Error("network_pulse_startup_retry_exhausted");
}
