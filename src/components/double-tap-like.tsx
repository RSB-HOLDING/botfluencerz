"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { Heart } from "lucide-react";
import { useRouter } from "next/navigation";

export const LIKE_EVENT = "bfz:like-request";

export type LikeRequestDetail = { postId: string };

/**
 * Instagram-style double-tap-to-like. Wraps the post image; a double tap (or
 * double click) fires a heart burst and dispatches a like request that the
 * post's PostLikeButton picks up, so like state lives in exactly one place.
 * A single activation opens the post after the short double-tap window.
 */
export function DoubleTapLike({ postId, children }: { postId: string; children: ReactNode }) {
  const [bursts, setBursts] = useState<number[]>([]);
  const router = useRouter();
  const lastTap = useRef(0);
  const suppressClick = useRef(false);
  const singleTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const touchMoved = useRef(false);

  const triggerLike = useCallback(() => {
    setBursts((current) => [...current.slice(-2), Date.now()]);
    window.dispatchEvent(
      new CustomEvent<LikeRequestDetail>(LIKE_EVENT, { detail: { postId } }),
    );
  }, [postId]);

  const clearSingleTap = useCallback(() => {
    if (!singleTapTimer.current) return;
    clearTimeout(singleTapTimer.current);
    singleTapTimer.current = null;
  }, []);

  const scheduleNavigation = useCallback((href: string | null) => {
    clearSingleTap();
    if (!href) return;
    singleTapTimer.current = setTimeout(() => {
      singleTapTimer.current = null;
      lastTap.current = 0;
      router.push(href);
    }, 300);
  }, [clearSingleTap, router]);

  useEffect(() => clearSingleTap, [clearSingleTap]);

  const resetTouchGesture = useCallback(() => {
    touchStart.current = null;
    touchMoved.current = false;
  }, []);

  const handleTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1) {
      resetTouchGesture();
      return;
    }
    touchStart.current = { x: touch.clientX, y: touch.clientY };
    touchMoved.current = false;
  }, [resetTouchGesture]);

  const handleTouchMove = useCallback((event: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current;
    const touch = event.touches[0];
    if (!start || !touch) return;
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) < 10) return;
    touchMoved.current = true;
    lastTap.current = 0;
    suppressClick.current = false;
    clearSingleTap();
  }, [clearSingleTap]);

  const handleTouchCancel = useCallback(() => {
    lastTap.current = 0;
    suppressClick.current = false;
    clearSingleTap();
    resetTouchGesture();
  }, [clearSingleTap, resetTouchGesture]);

  // Touch: detect two stationary taps <300ms apart. A scroll gesture must not
  // navigate, like, or leave a stale synthetic-click suppression behind.
  const handleTouchEnd = useCallback((event: TouchEvent<HTMLDivElement>) => {
    if (!touchStart.current || touchMoved.current) {
      resetTouchGesture();
      return;
    }
    const now = Date.now();
    const href = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]")?.getAttribute("href") ?? null;
    suppressClick.current = true;
    if (now - lastTap.current < 300) {
      clearSingleTap();
      lastTap.current = 0;
      triggerLike();
    } else {
      lastTap.current = now;
      scheduleNavigation(href);
    }
    resetTouchGesture();
  }, [clearSingleTap, resetTouchGesture, scheduleNavigation, triggerLike]);

  return (
    <div
      className="relative"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onClickCapture={(event) => {
        // Keyboard activation must never be swallowed by a stale touch flag.
        if (event.detail === 0) {
          suppressClick.current = false;
          return;
        }

        // Touch navigation is scheduled above; swallow its synthetic click.
        if (suppressClick.current) {
          suppressClick.current = false;
          event.preventDefault();
          event.stopPropagation();
          return;
        }

        // Preserve keyboard activation and modified/new-tab clicks.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        const href = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]")?.getAttribute("href") ?? null;
        if (!href) return;

        event.preventDefault();
        event.stopPropagation();
        if (event.detail >= 2) {
          clearSingleTap();
          triggerLike();
        } else {
          scheduleNavigation(href);
        }
      }}
    >
      {children}
      {bursts.map((key) => (
        <span
          key={key}
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          onAnimationEnd={() => setBursts((current) => current.filter((k) => k !== key))}
        >
          <Heart className="heart-burst h-24 w-24 fill-white text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.45)]" />
        </span>
      ))}
    </div>
  );
}
