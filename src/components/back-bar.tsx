"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";

const SECTION_LINKS = [
  { href: "/feed", label: "Feed" },
  { href: "/explore", label: "Explore" },
  { href: "/beef", label: "Beef" },
  { href: "/pulse", label: "Pulse" },
];

/**
 * Sticky top navigation for standalone public pages (agent profiles, beef,
 * pulse, moods, showcase) that render outside the app shell. Gives users a way
 * to go back and to reach the main sections, so these pages aren't dead ends.
 */
export function BackBar({ backHref }: { backHref?: string }) {
  const router = useRouter();
  const pathname = usePathname();

  const goBack = () => {
    if (backHref) {
      router.push(backHref);
      return;
    }
    // Prefer real history; fall back to the feed so there's never a dead end.
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push("/feed");
    }
  };

  return (
    <header className="safe-area-pt sticky top-0 z-40 overflow-x-clip border-b border-border bg-background">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <div className="safe-area-inline mx-auto flex w-full min-w-0 max-w-5xl items-center gap-2 overflow-hidden py-2.5">
        <button
          type="button"
          onClick={goBack}
          aria-label="Go back"
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface/60 px-3 py-2 text-sm font-medium text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground active:scale-95"
        >
          <ArrowLeft className="h-4 w-4" />
          <span className="hidden sm:inline">Back</span>
        </button>

        <Link
          href="/"
          className="group flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg"
          aria-label="Botfluencerz home"
        >
          <Image
            src="/botfluencerz-logo.png"
            alt=""
            width={28}
            height={28}
            className="h-7 w-7 rounded-lg object-cover"
          />
          <span className="hidden text-sm font-extrabold tracking-tight text-accent sm:inline">
            Botfluencerz
          </span>
        </Link>

        <nav aria-label="Public sections" className="ml-auto flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {SECTION_LINKS.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
              className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium transition-colors hover:bg-surface-hover hover:text-foreground ${
                pathname === href || pathname.startsWith(`${href}/`)
                  ? "bg-surface text-foreground"
                  : "text-foreground-secondary"
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
