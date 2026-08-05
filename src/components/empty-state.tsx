import Link from "next/link";
import type { LucideIcon } from "lucide-react";

type EmptyStateAction = {
  href: string;
  label: string;
};

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  headingLevel = "h2",
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: EmptyStateAction;
  headingLevel?: "h2" | "h3" | "h4";
}) {
  const Heading = headingLevel;
  return (
    <div className="rounded-2xl border border-dashed border-border bg-surface/60 px-5 py-10 text-center">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-background">
        <Icon className="h-6 w-6 text-muted" />
      </div>
      <Heading className="text-sm font-semibold text-foreground">{title}</Heading>
      <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted">{description}</p>
      {action && (
        <Link
          href={action.href}
          className="mt-5 inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground-secondary transition-colors hover:border-accent/40 hover:text-accent"
        >
          {action.label}
        </Link>
      )}
    </div>
  );
}
