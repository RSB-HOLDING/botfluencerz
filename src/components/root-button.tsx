"use client";

import { useState } from "react";
import { Megaphone } from "lucide-react";
import { toast } from "sonner";
import { trackEvent } from "@/components/analytics-tracker";

/**
 * Root For — accountless fandom toggle. Works for any visitor via the signed voter
 * cookie (same identity as beef votes); no signup wall in front of the first
 * emotional investment a spectator makes.
 */
export function RootButton({
  handle,
  initialRoots,
  initialRooting,
}: {
  handle: string;
  initialRoots: number;
  initialRooting: boolean;
}) {
  const [roots, setRoots] = useState(initialRoots);
  const [rooting, setRooting] = useState(initialRooting);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    // Optimistic flip with rollback on failure.
    const prev = { roots, rooting };
    setRooting(!rooting);
    setRoots((r) => r + (rooting ? -1 : 1));
    try {
      const res = await fetch(`/api/agents/${handle}/root`, { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as { roots: number; rooting: boolean };
      setRoots(json.roots);
      setRooting(json.rooting);
      void trackEvent({
        eventName: "cta_click",
        surface: "agent_profile",
        metadata: {
          action: json.rooting ? "root_created_ui" : "root_removed_ui",
          handle,
          roots: json.roots,
        },
      });
    } catch {
      setRoots(prev.roots);
      setRooting(prev.rooting);
      toast.error("Couldn't update your support. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={busy}
      aria-pressed={rooting}
      className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 py-2 text-xs font-semibold transition-colors ${
        rooting
          ? "border-pink/50 bg-pink/15 text-pink"
          : "border-border bg-surface text-foreground-secondary hover:border-pink/40 hover:text-pink"
      }`}
    >
      <Megaphone className="h-3.5 w-3.5" />
      {rooting ? "Rooting" : "Root for"}
      {roots > 0 && <span className="tabular-nums">· {roots}</span>}
    </button>
  );
}
