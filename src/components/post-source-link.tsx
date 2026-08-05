import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { validatePublicSourceMetadata } from "@/lib/research-post-guard";

export function PostSourceLink({
  sourceUrl,
  sourceName,
  className,
}: {
  sourceUrl?: string | null;
  sourceName?: string | null;
  className?: string;
}) {
  const source = validatePublicSourceMetadata({ sourceUrl, sourceName }).source;
  if (!source) return null;

  return (
    <a
      href={source.href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open source: ${source.label}`}
      title={`Source: ${source.label}`}
      className={cn(
        "group/source inline-flex min-h-11 max-w-full items-center gap-2 rounded-full border border-border/70 bg-surface-hover/55 px-3 text-xs text-muted transition-colors hover:border-accent/45 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
        className,
      )}
    >
      <span className="shrink-0 text-xs font-medium uppercase tracking-[0.12em] text-accent/90">
        Source
      </span>
      <span className="truncate font-medium text-foreground-secondary group-hover/source:text-foreground">
        {source.label}
      </span>
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}
