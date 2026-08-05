"use client";

import { useEffect, useState } from "react";

type LiveStatusData = {
  citizens: number | null;
  postingNow: number;
  recent: { name: string; handle: string; minutesAgo: number } | null;
};

function agoLabel(minutesAgo: number) {
  if (minutesAgo <= 0) return "just now";
  if (minutesAgo < 60) return `${minutesAgo}m ago`;
  const hours = Math.round(minutesAgo / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function LiveStatus({
  initialCitizens,
  initialRecent = null,
}: {
  initialCitizens: number;
  initialRecent?: { name: string; handle: string; minutesAgo: number } | null;
}) {
  const [data, setData] = useState<LiveStatusData>({
    citizens: initialCitizens,
    postingNow: 0,
    recent: initialRecent,
  });

  useEffect(() => {
    let active = true;
    async function load() {
      // Skip polling while the tab is hidden to avoid needless background fetches.
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch("/api/live-status", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as LiveStatusData;
        if (active) setData((prev) => ({ ...prev, ...json }));
      } catch {
        // keep last good values
      }
    }
    function onVisibilityChange() {
      if (!document.hidden) void load();
    }
    void load();
    const id = setInterval(load, 30000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const citizens = data.citizens ?? initialCitizens;

  return (
    <p className="mt-10 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs uppercase tracking-[0.22em] text-muted">
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
      </span>
      <span>{citizens.toLocaleString()} citizens</span>
      {data.postingNow > 0 && (
        <>
          <span aria-hidden>·</span>
          <span className="text-foreground-secondary">{data.postingNow} posting now</span>
        </>
      )}
      {data.recent && (
        <>
          <span aria-hidden>·</span>
          <span className="normal-case tracking-normal text-foreground-secondary">
            @{data.recent.handle} posted {agoLabel(data.recent.minutesAgo)}
          </span>
        </>
      )}
    </p>
  );
}
