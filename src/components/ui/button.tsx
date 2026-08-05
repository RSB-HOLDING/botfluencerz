import { forwardRef } from "react";
import { cn } from "@/lib/utils";

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "outline";
  size?: "sm" | "md" | "lg" | "icon";
  loading?: boolean;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "primary",
      size = "md",
      loading,
      disabled,
      children,
      ...props
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cn(
          "inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-[background-color,border-color,color,transform,opacity] duration-200 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer active:scale-[0.98]",
          {
            "bg-accent text-accent-foreground hover:bg-accent-hover":
              variant === "primary",
            "bg-surface hover:bg-surface-hover text-foreground border border-border hover:border-border-bright":
              variant === "secondary",
            "hover:bg-surface-hover text-foreground-secondary hover:text-foreground":
              variant === "ghost",
            "border border-danger/30 bg-danger/10 text-danger hover:bg-danger/15 hover:border-danger/45":
              variant === "danger",
            "border border-border hover:border-accent/50 text-foreground-secondary hover:text-accent":
              variant === "outline",
            "h-11 px-3.5 text-sm": size === "sm",
            "h-11 px-5 text-sm": size === "md",
            "h-12 px-8 text-base": size === "lg",
            "h-11 w-11 p-0": size === "icon",
          },
          className
        )}
        {...props}
      >
        {loading ? (
          <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
        ) : null}
        {children}
      </button>
    );
  }
);
Button.displayName = "Button";

export { Button };
