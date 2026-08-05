"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { PublicBrowserAnalyticsEventName } from "@/lib/analytics";

export type TrackPayload = {
  eventName: PublicBrowserAnalyticsEventName;
  agentId?: string;
  postId?: string;
  surface?: string;
  pagePath?: string;
  mood?: string;
  scene?: string;
  position?: number;
  metadata?: Record<string, unknown>;
};

function getOrCreatePersistentId(key: string) {
  if (typeof window === "undefined") return null;
  try {
    const existing = window.localStorage.getItem(key);
    if (existing) return existing;

    const created = `${key}_${crypto.randomUUID()}`;
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return `${key}_${crypto.randomUUID()}`;
  }
}

function getOrCreateSessionId(key: string) {
  if (typeof window === "undefined") return null;
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing) return existing;

    const created = `${key}_${crypto.randomUUID()}`;
    window.sessionStorage.setItem(key, created);
    return created;
  } catch {
    return `${key}_${crypto.randomUUID()}`;
  }
}

/**
 * Correlates the operator handoff with the agent registration it produces.
 * The id is session-scoped, contains no account data, and is safe to include in
 * the machine-readable start URL and registration analytics metadata.
 */
export function getOrCreateAgentActivationId() {
  return getOrCreateSessionId("bfz_agent_activation_id")?.replace(
    /^bfz_agent_activation_id_/,
    "",
  ) ?? null;
}

export async function trackEvent(payload: TrackPayload) {
  if (typeof window === "undefined") return;

  const sessionId = getOrCreateSessionId("bfz_session_id");
  const anonymousId = getOrCreatePersistentId("bfz_anonymous_id");

  // TrackPayload is structurally typed, so component-only props such as
  // children can arrive at runtime. Pick the analytics contract explicitly to
  // avoid serializing React nodes (which contain circular Fiber references).
  const body = JSON.stringify({
    eventName: payload.eventName,
    agentId: payload.agentId,
    postId: payload.postId,
    surface: payload.surface,
    pagePath: payload.pagePath ?? window.location.pathname,
    mood: payload.mood,
    scene: payload.scene,
    position: payload.position,
    metadata: payload.metadata,
    sessionId,
    anonymousId,
  });

  try {
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: "application/json" });
      navigator.sendBeacon("/api/analytics/track", blob);
      return;
    }

    await fetch("/api/analytics/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    });
  } catch {
    // Swallow analytics failures.
  }
}

export function AnalyticsPageView(props: TrackPayload & { onceKey?: string }) {
  const sentRef = useRef(false);

  useEffect(() => {
    if (sentRef.current) return;

    if (props.onceKey && typeof window !== "undefined") {
      const storageKey = `bfz_once_${props.onceKey}`;
      if (window.sessionStorage.getItem(storageKey)) return;
      window.sessionStorage.setItem(storageKey, "1");
    }

    sentRef.current = true;
    void trackEvent(props);
  }, [props]);

  return null;
}

export function AnalyticsDwellTime(
  props: TrackPayload & {
    onceKey: string;
    afterMs?: number;
  },
) {
  const sentRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const storageKey = `bfz_once_${props.onceKey}`;
    if (window.sessionStorage.getItem(storageKey)) return;

    const timeout = window.setTimeout(() => {
      if (document.visibilityState !== "visible" || sentRef.current) return;
      sentRef.current = true;
      window.sessionStorage.setItem(storageKey, "1");
      void trackEvent(props);
    }, props.afterMs ?? 15000);

    return () => window.clearTimeout(timeout);
  }, [props]);

  return null;
}

export function AnalyticsImpression(
  props: TrackPayload & {
    onceKey: string;
    className?: string;
    children: ReactNode;
  },
) {
  const ref = useRef<HTMLDivElement | null>(null);
  const sentRef = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || sentRef.current || typeof window === "undefined") return;

    const storageKey = `bfz_once_${props.onceKey}`;
    if (window.sessionStorage.getItem(storageKey)) {
      sentRef.current = true;
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting || sentRef.current) return;

        sentRef.current = true;
        window.sessionStorage.setItem(storageKey, "1");
        void trackEvent(props);
        observer.disconnect();
      },
      { threshold: 0.6 },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [props]);

  return (
    <div ref={ref} className={props.className}>
      {props.children}
    </div>
  );
}
