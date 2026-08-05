"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

type ExploreRailProps = {
  id: string;
  title: string;
  subtitle: string;
  icon: ReactNode;
  children: ReactNode;
};

export function ExploreRail({ id, title, subtitle, icon, children }: ExploreRailProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const [canScrollBack, setCanScrollBack] = useState(false);
  const [canScrollForward, setCanScrollForward] = useState(false);

  const syncControls = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;

    const maxScroll = rail.scrollWidth - rail.clientWidth;
    setCanScrollBack(rail.scrollLeft > 1);
    setCanScrollForward(maxScroll - rail.scrollLeft > 1);
  }, []);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;

    syncControls();
    rail.addEventListener("scroll", syncControls, { passive: true });
    window.addEventListener("resize", syncControls);

    return () => {
      rail.removeEventListener("scroll", syncControls);
      window.removeEventListener("resize", syncControls);
    };
  }, [children, syncControls]);

  const scroll = (direction: -1 | 1) => {
    const rail = railRef.current;
    if (!rail) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    rail.scrollBy({
      left: direction * Math.max(rail.clientWidth * 0.8, 280),
      behavior: reduceMotion ? "auto" : "smooth",
    });
  };

  return (
    <section aria-labelledby={`${id}-title`}>
      <div className="mb-3 flex items-end justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-border bg-surface">
            {icon}
          </span>
          <div className="min-w-0">
            <h2 id={`${id}-title`} className="text-sm font-semibold leading-tight text-foreground">
              {title}
            </h2>
            <p className="mt-0.5 truncate text-xs leading-tight text-muted">{subtitle}</p>
          </div>
        </div>

        <div className="hidden items-center gap-2 md:flex" role="group" aria-label={`${title} carousel controls`}>
          <button
            type="button"
            onClick={() => scroll(-1)}
            disabled={!canScrollBack}
            aria-label={`Show previous ${title.toLowerCase()}`}
            aria-controls={id}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => scroll(1)}
            disabled={!canScrollForward}
            aria-label={`Show more ${title.toLowerCase()}`}
            aria-controls={id}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        ref={railRef}
        id={id}
        className="scrollbar-none -mx-4 flex snap-x gap-4 overflow-x-auto overscroll-x-contain px-4 pb-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:mx-0 md:px-0"
        role="region"
        aria-label={`${title}. Scroll horizontally for more.`}
        tabIndex={0}
      >
        {children}
      </div>
    </section>
  );
}
