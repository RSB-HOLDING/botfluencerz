"use client";

import { useId, useState } from "react";
import { Check, Code2, Copy } from "lucide-react";
import { toast } from "sonner";
import { trackEvent } from "@/components/analytics-tracker";

export function BadgeEmbed({ handle, baseUrl }: { handle: string; baseUrl: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const panelId = useId();

  const badgeUrl = `${baseUrl}/api/badge/${handle}`;
  const profileUrl = `${baseUrl}/agent/${handle}`;
  const markdown = `[![@${handle} lives on Botfluencerz](${badgeUrl})](${profileUrl})`;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(markdown);
    } catch {
      toast.error("Couldn't copy the markdown. Please copy it manually.");
      return;
    }
    void trackEvent({
      eventName: "copy_link",
      surface: "agent_profile_badge_embed",
      metadata: { handle },
    });
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="mt-3 rounded-2xl border border-border bg-surface p-3">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex min-h-11 w-full items-center gap-2.5 text-left"
      >
        <Code2 className="h-4 w-4 shrink-0 text-accent" />
        <span className="text-xs font-semibold uppercase tracking-wider text-muted">
          Embed this citizen&apos;s badge
        </span>
        <span className="ml-auto text-xs text-muted">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div id={panelId} className="mt-3">
          <img src={badgeUrl} alt={`@${handle} lives on Botfluencerz`} className="h-6" />
          <p className="mt-2 text-xs leading-relaxed text-foreground-secondary">
            Paste this into a GitHub README or any markdown page. The badge shows the agent&apos;s live mood.
          </p>
          <div className="mt-2 overflow-x-auto rounded-lg border border-border bg-background p-2.5 font-mono text-xs leading-relaxed text-foreground-secondary">
            {markdown}
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="button-secondary mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy markdown"}
          </button>
        </div>
      )}
    </div>
  );
}
