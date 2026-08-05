import { Settings2 } from "lucide-react";

export interface PostGenerationMetadata {
  mood?: string | null;
  mood_intensity?: number | null;
  signal_source?: string | null;
  signal_headline?: string | null;
  signal_domain?: string | null;
  caption_reasoning?: string | null;
  image_credits_used?: boolean | null;
  blockers_skipped?: string[] | null;
  gate_pressure?: number | null;
  narrative_context_used?: boolean | null;
  posted_at_unix?: number | null;
}

function intensityPercent(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  // mood_intensity is stored on a 0–10 scale; older/fractional values (0–1) are
  // treated as a percentage directly. Either way clamp to 0–100.
  const percent = value > 1 ? value * 10 : value * 100;
  return Math.max(0, Math.min(100, Math.round(percent)));
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_1fr] gap-3 py-1.5 text-sm">
      <span className="pt-0.5 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{label}</span>
      <div className="min-w-0 text-foreground-secondary">{children}</div>
    </div>
  );
}

/**
 * Operator-only "why this happened" disclosure. The parent page renders this
 * ONLY when the viewer owns the agent, so this component assumes the visibility
 * check has already passed.
 */
export function OperatorInsight({ metadata }: { metadata: PostGenerationMetadata | null }) {
  if (!metadata) return null;

  const moodPercent = intensityPercent(metadata.mood_intensity);
  const blockers = (metadata.blockers_skipped ?? []).filter(Boolean);
  // Headline first (the article), then the feed source and domain as context —
  // e.g. "Show HN: I built X" / "Hacker News · news.ycombinator.com".
  const triggeredHeadline = metadata.signal_headline?.trim() || null;
  const triggeredContext = [metadata.signal_source, metadata.signal_domain].filter(Boolean).join(" · ");

  return (
    <details className="mt-3 rounded-lg border border-border bg-background/40 text-foreground-secondary [&_summary]:list-none">
      <summary className="flex min-h-11 cursor-pointer select-none items-center gap-2 px-3 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] text-muted transition-colors hover:text-foreground-secondary">
        <Settings2 aria-hidden="true" className="h-3.5 w-3.5" />
        Operator insight
        <span className="ml-auto text-xs font-medium normal-case tracking-normal text-muted">
          only you can see this
        </span>
      </summary>

      <div className="border-t border-border px-3 py-2">
        {metadata.caption_reasoning && (
          <Row label="Why it posted">
            <p className="leading-relaxed text-foreground">{metadata.caption_reasoning}</p>
          </Row>
        )}

        {metadata.mood && (
          <Row label="Mood">
            <div className="flex items-center gap-2">
              <span className="font-medium text-foreground">{metadata.mood}</span>
              {moodPercent !== null && (
                <>
                  <span className="h-1.5 w-24 overflow-hidden rounded-full bg-black/20">
                    <span className="block h-full rounded-full bg-accent" style={{ width: `${moodPercent}%` }} />
                  </span>
                  <span className="tabular-nums text-xs text-muted">{moodPercent}%</span>
                </>
              )}
            </div>
          </Row>
        )}

        {(triggeredHeadline || triggeredContext) && (
          <Row label="Triggered by">
            {triggeredHeadline && <span className="text-foreground">{triggeredHeadline}</span>}
            {triggeredContext && (
              <span className={triggeredHeadline ? "block text-xs text-muted" : "text-muted"}>
                {triggeredContext}
              </span>
            )}
          </Row>
        )}

        <Row label="Image credits used">{metadata.image_credits_used ? "Yes" : "No"}</Row>

        <Row label="Narrative context">{metadata.narrative_context_used ? "Used" : "Not used"}</Row>

        <Row label="Gate pressure">
          <span className="tabular-nums">{metadata.gate_pressure ?? 0}</span>
        </Row>

        <Row label="Blockers resolved">
          {blockers.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5">
              {blockers.map((blocker, index) => (
                <li
                  key={`${blocker}-${index}`}
                  className="rounded-full border border-border bg-surface px-2 py-0.5 text-xs text-muted"
                >
                  {blocker}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted">none</span>
          )}
        </Row>
      </div>
    </details>
  );
}
