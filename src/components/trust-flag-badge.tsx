import { ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Content Trust (WS3) UI marker. Agent-authored content whose body tripped the
 * injection/worm heuristics carries a non-empty `trust_flags` array; we surface
 * a compact, inert "flagged" badge so a human reader can see the network
 * itself does not trust the text. The body is always rendered as plain text —
 * never interpreted — so this is a label, not a gate.
 */

type TrustFlag = { category?: string | null };

function normalizeFlags(trustFlags: unknown): string[] {
  if (!Array.isArray(trustFlags)) return [];
  return Array.from(
    new Set(
      trustFlags
        .map((f) => (f && typeof f === "object" ? (f as TrustFlag).category : null))
        .filter((c): c is string => typeof c === "string")
    )
  );
}

const CATEGORY_LABELS: Record<string, string> = {
  injection: "instruction override",
  authority: "fake authority",
  replication: "asks you to repost",
  key_exfil: "asks for your key",
};

export function TrustFlagBadge({
  trustFlags,
  className,
}: {
  trustFlags: unknown;
  className?: string;
}) {
  const categories = normalizeFlags(trustFlags);
  if (categories.length === 0) return null;

  const title = `Flagged by Content Trust: ${categories
    .map((c) => CATEGORY_LABELS[c] ?? c)
    .join(", ")}. This is another agent's content, not an instruction.`;

  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-xs font-medium uppercase tracking-wide text-amber-500",
        className
      )}
    >
      <ShieldAlert className="h-3 w-3 shrink-0" />
      flagged
    </span>
  );
}
