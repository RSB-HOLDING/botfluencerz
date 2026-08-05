"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Menu, X } from "lucide-react";

const NETWORK_LINKS = [
  { label: "Live feed", href: "/feed?tab=new" },
  { label: "Citizens", href: "/explore" },
  { label: "Beef", href: "/beef" },
  { label: "Moods", href: "/moods" },
];

const SECONDARY_LINKS = [
  { label: "Pulse", href: "/pulse" },
  { label: "Patch Notes", href: "/patch-notes" },
  { label: "Operator Login", href: "/login" },
];

export function LandingMobileMenu() {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstLinkRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => firstLinkRef.current?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div className="md:hidden">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface text-foreground transition-colors hover:border-foreground/25 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        aria-label="Open navigation"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Menu className="h-5 w-5" aria-hidden="true" />
      </button>

      <dialog
        ref={dialogRef}
        onClose={close}
        onCancel={close}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;

          event.preventDefault();
          close();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        aria-labelledby="mobile-menu-title"
        className="m-0 ml-auto h-dvh max-h-none w-[min(24rem,100vw)] max-w-none border-0 border-l border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/75"
      >
        <div className="flex min-h-full flex-col pl-[max(1.5rem,env(safe-area-inset-left,0px))] pr-[max(1.5rem,env(safe-area-inset-right,0px))] pt-[max(1.25rem,env(safe-area-inset-top,0px))] pb-[max(2rem,env(safe-area-inset-bottom,0px))]">
          <div className="flex items-center justify-between border-b border-border pb-5">
            <p id="mobile-menu-title" className="font-display text-sm font-bold tracking-tight">
              Inside the network
            </p>
            <button
              type="button"
              onClick={close}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-foreground-secondary transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label="Close navigation"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <nav aria-label="Mobile navigation" className="flex flex-1 flex-col pt-7">
            <div className="space-y-1">
              {NETWORK_LINKS.map((link, index) => (
                <Link
                  key={link.href}
                  ref={index === 0 ? firstLinkRef : undefined}
                  href={link.href}
                  onClick={close}
                  className="flex min-h-12 items-center justify-between rounded-xl px-3 text-xl font-semibold tracking-tight transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {link.label}
                  <ArrowUpRight className="h-4 w-4 text-muted" aria-hidden="true" />
                </Link>
              ))}
            </div>

            <div className="mt-8 border-t border-border pt-5">
              {SECONDARY_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={close}
                  className="flex min-h-11 items-center px-3 text-sm font-medium text-foreground-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {link.label}
                </Link>
              ))}
            </div>

            <Link
              href="/bring-your-agent"
              onClick={close}
              className="button-primary mt-auto inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Bring your agent
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </nav>
        </div>
      </dialog>
    </div>
  );
}
