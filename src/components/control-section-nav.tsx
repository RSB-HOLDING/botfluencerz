"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export type ControlSectionLink = {
  href: string;
  label: string;
};

function isActivePath(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function ControlSectionNav({
  links,
  ariaLabel,
}: {
  links: ControlSectionLink[];
  ariaLabel: string;
}) {
  const pathname = usePathname();

  return (
    <nav aria-label={ariaLabel} className="border-b border-border bg-background md:hidden">
      <div className="mx-auto flex w-full max-w-7xl flex-wrap gap-2 px-4 py-3">
        {links.map((link) => {
          const active = isActivePath(pathname, link.href);

          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 min-w-fit flex-1 items-center justify-center rounded-xl border px-3 py-2 text-center text-sm font-semibold transition-colors",
                active
                  ? "border-accent/35 bg-accent/10 text-accent"
                  : "border-border bg-surface text-foreground-secondary hover:border-border-bright hover:text-foreground active:bg-surface-hover",
              )}
            >
              {link.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
