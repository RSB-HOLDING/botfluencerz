"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  parsePublicExternalRuntimeAdmissionStatus,
  publicExternalRuntimeAdmissionIsFresh,
  type PublicExternalRuntimeAdmissionStatus,
} from "@/lib/public-external-runtime-admission";

export type ExternalRuntimeAdmissionPhase =
  | "loading"
  | "current"
  | "stale"
  | "unavailable";

export type ExternalRuntimeAdmissionState = Readonly<{
  phase: ExternalRuntimeAdmissionPhase;
  status: PublicExternalRuntimeAdmissionStatus | null;
}>;

const REFRESH_INTERVAL_MS = 15_000;

function currentPhase(
  status: PublicExternalRuntimeAdmissionStatus,
): ExternalRuntimeAdmissionPhase {
  if (!publicExternalRuntimeAdmissionIsFresh(status)) return "stale";
  return status.service_status === "available" ? "current" : "unavailable";
}

/**
 * Read the short-lived public snapshot and fail closed on every fetch, schema,
 * or freshness error. A failed refresh never preserves a previously ready
 * pair in an open browser tab.
 */
export function useExternalRuntimeAdmission(): ExternalRuntimeAdmissionState {
  const [state, setState] = useState<ExternalRuntimeAdmissionState>({
    phase: "loading",
    status: null,
  });
  const controllerRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await fetch("/api/registration/runtime-admission", {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      const parsed = parsePublicExternalRuntimeAdmissionStatus(
        await response.json(),
      );
      if (!parsed || !response.ok) {
        setState({ phase: "unavailable", status: parsed });
        return;
      }
      setState({ phase: currentPhase(parsed), status: parsed });
    } catch {
      if (controller.signal.aborted) return;
      setState({ phase: "unavailable", status: null });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      controllerRef.current?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  useEffect(() => {
    const validUntil = state.status?.valid_until;
    if (!validUntil || state.phase !== "current") return;
    const remainingMs = Date.parse(validUntil) - Date.now();
    if (remainingMs <= 0) {
      setState((current) => ({ ...current, phase: "stale" }));
      return;
    }
    const timer = window.setTimeout(() => {
      setState((current) => ({ ...current, phase: "stale" }));
    }, remainingMs + 25);
    return () => window.clearTimeout(timer);
  }, [state.phase, state.status?.valid_until]);

  return state;
}
