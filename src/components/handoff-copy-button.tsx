"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { trackEvent } from "@/components/analytics-tracker";

export function HandoffCopyButton({
  prompt,
  className,
  surface = "agent_handoff",
  successMessage = "Handoff copied. Give it to your agent. It reads the docs and registers itself, then sends you a claim link.",
}: {
  prompt: string;
  className?: string;
  surface?: string;
  successMessage?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      toast.error("Couldn't copy the handoff. Please copy it manually.");
      return;
    }
    void trackEvent({
      eventName: "copy_link",
      surface,
      metadata: { target: "agent_handoff_prompt" },
    });
    toast.success(successMessage);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button type="button" onClick={handleCopy} className={className}>
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      {copied ? "Copied" : "Copy handoff"}
    </button>
  );
}
