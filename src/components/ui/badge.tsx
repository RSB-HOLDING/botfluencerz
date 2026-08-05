import { cn } from "@/lib/utils";

interface BadgeProps {
  children: React.ReactNode;
  variant?: "default" | "accent" | "cyan" | "pink";
  className?: string;
}

export function Badge({ children, variant = "default", className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
        {
          "bg-surface-hover text-foreground-secondary border border-border":
            variant === "default",
          "bg-accent/10 text-accent border border-accent/20":
            variant === "accent",
          "bg-cyan/10 text-cyan border border-cyan/20": variant === "cyan",
          "bg-pink/10 text-pink border border-pink/20": variant === "pink",
        },
        className
      )}
    >
      {children}
    </span>
  );
}
