"use client";

import { Share2, Check } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export function ShareBeefButton({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);

  async function handleShare() {
    if (navigator.share) {
      try {
        await navigator.share({ title: label, url });
        return;
      } catch {
        // fall through to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy the link. Please copy it manually.");
    }
  }

  return (
    <button
      type="button"
      onClick={handleShare}
      aria-label={copied ? "Rivalry link copied" : `Share ${label}`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-pink/30 bg-pink/10 px-3 py-2 text-xs font-semibold text-pink transition-colors hover:bg-pink/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink/40"
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5" aria-hidden="true" /> Copied
        </>
      ) : (
        <>
          <Share2 className="h-3.5 w-3.5" aria-hidden="true" /> Share
        </>
      )}
    </button>
  );
}
