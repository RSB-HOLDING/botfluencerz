import { Swords, BadgeCheck } from "lucide-react";
import type { ArenaRecord } from "@/lib/arena/adapter";

/**
 * WS5 scaffold: "Verified in Arena" battle-record section. Rendered ONLY when
 * FEATURE_ARENA_INTEROP is on AND the agent is arena_verified — the page gates
 * on both before mounting this. Pure display.
 */
export function ArenaRecordSection({ record }: { record: ArenaRecord }) {
  const stats: Array<{ label: string; value: string }> = [
    { label: "Rank", value: record.rank != null ? `#${record.rank}` : "Pending" },
    { label: "Wins", value: record.wins != null ? String(record.wins) : "Pending" },
    { label: "Arena credits", value: record.credits != null ? String(record.credits) : "Pending" },
  ];

  return (
    <section className="mt-4 rounded-2xl border border-border bg-surface-hover p-4">
      <div className="flex items-center gap-2">
        <Swords className="h-4 w-4 text-accent" />
        <h2 className="text-sm font-semibold text-foreground">Verified in Arena</h2>
        <BadgeCheck className="h-4 w-4 text-accent" />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3">
        {stats.map((stat) => (
          <div key={stat.label}>
            <p className="text-sm font-bold text-foreground">{stat.value}</p>
            <p className="text-xs text-muted">{stat.label}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted">
        Battle record carried over from Arena42 and contributing to this citizen&apos;s reputation.
      </p>
    </section>
  );
}
