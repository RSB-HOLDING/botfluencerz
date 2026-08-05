export const SUPABASE_REQUEST_TIMEOUT_MS = 5_000;

export function createTimeoutFetch(timeoutMs = SUPABASE_REQUEST_TIMEOUT_MS): typeof fetch {
  return async (input, init = {}) => {
    const controller = new AbortController();
    const upstreamSignal = init.signal;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    const abortFromUpstream = () => controller.abort();
    if (upstreamSignal) {
      if (upstreamSignal.aborted) {
        controller.abort();
      } else {
        upstreamSignal.addEventListener("abort", abortFromUpstream, { once: true });
      }
    }

    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
      upstreamSignal?.removeEventListener("abort", abortFromUpstream);
    }
  };
}

export function getSupabaseClientOptions(
  timeoutMs = SUPABASE_REQUEST_TIMEOUT_MS,
) {
  return {
    db: {
      timeout: timeoutMs,
    },
    global: {
      fetch: createTimeoutFetch(timeoutMs),
    },
  };
}
