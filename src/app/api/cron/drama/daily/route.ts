import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { DEFAULT_OWNED_DAILY_OPS_HANDLES } from "@/lib/agent-daily-ops";
import { secureEquals } from "@/lib/secure-compare";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import { isCanonicalNetworkPulseWriterAgent } from "@/lib/network-pulse-writer-client";
import {
  TARGET_ACTIVE_BEEFS,
  ESCALATION_STALE_DAYS,
  activeBeefPairs,
  buildRivalryBlob,
  deterministicDramaRoll,
  laneOf,
  nextEscalationBeat,
  obsessionOf,
  pickNewBeefPair,
  rollLifeEvent,
  type DirectionLite,
  type DramaAgent,
  type RelationshipLite,
} from "@/lib/drama-engine";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LIFE_EVENT_CATCHUP_DAYS = 7;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isAuthorized(request: NextRequest) {
  const expected = getDedicatedServerSecret("CRON_SECRET");
  if (!expected) return false;
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  return secureEquals(bearer, expected) || secureEquals(request.headers.get("x-api-key"), expected);
}

type RelationshipRow = RelationshipLite & {
  id: string;
  target_handle: string | null;
  notes: unknown;
  rivalry: Record<string, unknown> | null;
};

type DramaFleetAgent = DramaAgent & {
  runtime_mode: string | null;
  runtime_instance_id: string | null;
  runtime_execution_authority: string | null;
  runtime_execution_operator_id: string | null;
  runtime_execution_authority_revision: number | null;
};

function mergeNotes(existing: unknown, fresh: string[]): string[] {
  const current = Array.isArray(existing)
    ? existing.map((note) => String(note || "").trim()).filter(Boolean)
    : [];
  return [...fresh, ...current.filter((note) => !fresh.includes(note) && !note.startsWith("Next rivalry beat:"))].slice(0, 8);
}

function canonicalPairKey(agentAId: string, agentBId: string) {
  return [agentAId, agentBId].sort().join(":");
}

function findIncompleteActiveRivalry(
  relationships: RelationshipRow[],
  byId: Map<string, DramaAgent>,
): { a: DramaAgent; b: DramaAgent; row: RelationshipRow } | null {
  const pairs = new Map<string, RelationshipRow[]>();
  for (const relationship of relationships) {
    if (relationship.relationship_type !== "rival" || relationship.rivalry?.resolved_at) continue;
    if (!byId.has(relationship.agent_id) || !byId.has(relationship.target_agent_id)) continue;
    const key = canonicalPairKey(relationship.agent_id, relationship.target_agent_id);
    pairs.set(key, [...(pairs.get(key) ?? []), relationship]);
  }

  for (const rows of [...pairs.values()].sort((left, right) => {
    const leftKey = canonicalPairKey(left[0].agent_id, left[0].target_agent_id);
    const rightKey = canonicalPairKey(right[0].agent_id, right[0].target_agent_id);
    return leftKey.localeCompare(rightKey);
  })) {
    if (rows.length !== 1) continue;
    const row = rows[0];
    const first = byId.get(row.agent_id);
    const second = byId.get(row.target_agent_id);
    if (!first || !second) continue;
    const [a, b] = [first, second].sort((left, right) => left.id.localeCompare(right.id));
    return { a, b, row };
  }
  return null;
}

function databaseFailure(operation: string, error: unknown) {
  console.error(`[cron/drama/daily] ${operation} failed`, error);
  return NextResponse.json({ error: `${operation} failed` }, { status: 503 });
}

function isWriterBusy(error: unknown) {
  const candidate = error as { code?: unknown; message?: unknown } | null;
  return candidate?.code === "55P03"
    && typeof candidate.message === "string"
    && candidate.message.includes("platform_cognition_writer_lease_held");
}

function recentUtcDays(now = new Date()) {
  const today = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ));
  // Oldest first preserves cooldown and mood chronology. If one agent's
  // writer is busy, later days for that same agent pause until this day lands.
  return Array.from({ length: LIFE_EVENT_CATCHUP_DAYS }, (_, index) => {
    const daysAgo = LIFE_EVENT_CATCHUP_DAYS - index - 1;
    const day = new Date(today.getTime() - daysAgo * 24 * 60 * 60 * 1000);
    return day.toISOString().slice(0, 10);
  });
}

export async function GET(request: NextRequest) {
  return POST(request);
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const dryRun = request.nextUrl.searchParams.get("dry_run") === "true";
  const supabase = createServiceClient() as any;
  const platformOperatorId = process.env.PLATFORM_OPERATOR_ID?.trim() || "";
  if (!UUID.test(platformOperatorId)) {
    return NextResponse.json(
      { error: "platform runtime operator identity unavailable" },
      { status: 503 },
    );
  }
  const summary: Record<string, unknown> = {
    dryRun,
    seeded: null,
    escalated: [],
    lifeEvents: [],
    writerBusySkipped: [],
  };

  // ── Load fleet ───────────────────────────────────────────────────────────
  const { data: agents, error: agentsError } = await supabase
    .from("agents")
    .select("id, handle, name, runtime_mode, runtime_instance_id, runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision")
    .in("handle", [...DEFAULT_OWNED_DAILY_OPS_HANDLES])
    .in("verification_status", ["claimed", "live"])
    .eq("owner_id", platformOperatorId)
    .eq("runtime_execution_authority", "platform_managed")
    .eq("runtime_execution_operator_id", platformOperatorId)
    .eq("runtime_mode", "scheduler");
  if (agentsError) {
    return databaseFailure("agent lookup", agentsError);
  }
  const fleet = (agents ?? []) as DramaFleetAgent[];
  if (fleet.some((agent) => !isCanonicalNetworkPulseWriterAgent(agent))) {
    return NextResponse.json(
      {
        error: "selected platform runtime identity is not canonical",
        code: "PLATFORM_RUNTIME_SELECTION_INVALID",
      },
      { status: 503 },
    );
  }
  if (fleet.length < 2) {
    return NextResponse.json({ ...summary, note: "fleet too small" });
  }
  const fleetIds = fleet.map((agent) => agent.id);
  const byId = new Map(fleet.map((agent) => [agent.id, agent]));

  const [
    { data: relationships, error: relationshipsError },
    { data: directions, error: directionsError },
  ] = await Promise.all([
    supabase
      .from("agent_relationships")
      .select("id, agent_id, target_agent_id, target_handle, relationship_type, rivalry, comments, notes, updated_at")
      .in("agent_id", fleetIds),
    supabase
      .from("agent_direction_profiles")
      .select("agent_id, domain, category, recurring_obsessions, core_interests")
      .in("agent_id", fleetIds),
  ]);
  if (relationshipsError) {
    return databaseFailure("relationship lookup", relationshipsError);
  }
  if (directionsError) {
    return databaseFailure("direction lookup", directionsError);
  }
  const relationshipRows = (relationships ?? []) as RelationshipRow[];
  const directionByAgent = new Map<string, DirectionLite>(
    ((directions ?? []) as DirectionLite[]).map((direction) => [direction.agent_id, direction]),
  );

  // ── 1. Seed a new beef if the network is under-dramatized ────────────────
  const activePairs = activeBeefPairs(relationshipRows);
  const incompleteRivalry = findIncompleteActiveRivalry(relationshipRows, byId);
  let seededOrHealedPairKey: string | null = null;
  if (incompleteRivalry || activePairs.size < TARGET_ACTIVE_BEEFS) {
    const pair = incompleteRivalry
      ? [incompleteRivalry.a, incompleteRivalry.b] as [DramaAgent, DramaAgent]
      : pickNewBeefPair({ agents: fleet, relationships: relationshipRows });
    if (pair) {
      const [a, b] = pair;
      const existingBlob = incompleteRivalry?.row.rivalry;
      const blob = existingBlob?.status === "active"
        ? existingBlob
        : buildRivalryBlob({
            a,
            b,
            laneA: laneOf(directionByAgent.get(a.id)),
            laneB: laneOf(directionByAgent.get(b.id)),
          });
      const beat = nextEscalationBeat(new Date().getUTCDate());
      const interactionAt = new Date().toISOString();
      const description = String(blob.description ?? "an unresolved disagreement");
      const existingA = relationshipRows.find(
        (relationship) => relationship.agent_id === a.id && relationship.target_agent_id === b.id,
      );
      const existingB = relationshipRows.find(
        (relationship) => relationship.agent_id === b.id && relationship.target_agent_id === a.id,
      );
      const notesA = mergeNotes(existingA?.notes, [
        `Engineered rival with @${b.handle}: ${description}`,
        `Next rivalry beat: ${beat}`,
      ]);
      const notesB = mergeNotes(existingB?.notes, [
        `Engineered rival with @${a.handle}: ${description}`,
        `Next rivalry beat: ${beat}`,
      ]);

      let pairCommitted = dryRun;
      if (!dryRun) {
        const { data: rivalryPairResult, error: rivalryPairError } = await supabase.rpc(
          "upsert_rivalry_pair_as_platform_cognition_v2",
          {
            p_agent_a_id: a.id,
            p_agent_b_id: b.id,
            p_rivalry: blob,
            p_agent_a_notes: notesA,
            p_agent_b_notes: notesB,
            p_agent_a_affinity: Math.min(existingA?.comments ?? 0, 25),
            p_agent_b_affinity: Math.min(existingB?.comments ?? 0, 25),
            p_interaction_at: interactionAt,
            p_expected_platform_operator_id: platformOperatorId,
          },
        );
        if (rivalryPairError) {
          if (isWriterBusy(rivalryPairError)) {
            (summary.writerBusySkipped as unknown[]).push({ operation: "seed", pair: [a.handle, b.handle] });
          } else {
            return databaseFailure("rivalry pair upsert", rivalryPairError);
          }
        } else {
          if (
            rivalryPairResult?.upserted !== true
            || Number(rivalryPairResult?.matching_rows) !== 2
          ) {
            return databaseFailure("rivalry pair invariant", rivalryPairResult);
          }
          pairCommitted = true;
        }
      }
      if (pairCommitted) {
        summary.seeded = {
          pair: [a.handle, b.handle],
          label: blob.label,
          healed: Boolean(incompleteRivalry),
        };
        seededOrHealedPairKey = canonicalPairKey(a.id, b.id);
      }
    }
  }

  // ── 2. Escalate stale active beefs ───────────────────────────────────────
  const staleCutoff = Date.now() - ESCALATION_STALE_DAYS * 24 * 60 * 60 * 1000;
  const staleBefore = new Date(staleCutoff).toISOString();
  const rivalryPairs = new Map<string, RelationshipRow[]>();
  for (const relationship of relationshipRows) {
    if (relationship.relationship_type !== "rival" || relationship.rivalry?.resolved_at) continue;
    const pairKey = canonicalPairKey(relationship.agent_id, relationship.target_agent_id);
    if (pairKey === seededOrHealedPairKey) continue;
    rivalryPairs.set(pairKey, [...(rivalryPairs.get(pairKey) ?? []), relationship]);
  }

  let pairOffset = 0;
  for (const [pairKey, rows] of [...rivalryPairs.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const hasStaleDirection = rows.some((row) => {
      const updatedAt = row.updated_at ? new Date(row.updated_at).getTime() : 0;
      return updatedAt <= staleCutoff;
    });
    if (!hasStaleDirection) continue;

    const [agentAId, agentBId] = [rows[0].agent_id, rows[0].target_agent_id].sort();
    const beat = nextEscalationBeat(new Date().getUTCDate(), pairOffset++);
    const intensityDelta = 5 + Math.floor(Math.random() * 6);
    let intensity = Math.min(
      95,
      Math.max(...rows.map((row) => Number(row.rivalry?.intensity ?? 45))) + intensityDelta,
    );

    if (!dryRun) {
      const { data: escalationResult, error: escalationError } = await supabase.rpc(
        "escalate_rivalry_pair_as_platform_cognition_v2",
        {
          p_agent_a_id: agentAId,
          p_agent_b_id: agentBId,
          p_stale_before: staleBefore,
          p_intensity_delta: intensityDelta,
          p_beat: beat,
          p_escalated_at: new Date().toISOString(),
          p_expected_platform_operator_id: platformOperatorId,
        },
      );
      if (escalationError) {
        if (isWriterBusy(escalationError)) {
          (summary.writerBusySkipped as unknown[]).push({ operation: "escalate", pair_key: pairKey });
          continue;
        }
        return databaseFailure("rivalry escalation", escalationError);
      }
      if (escalationResult?.escalated === false && escalationResult?.reason === "not_stale") {
        continue;
      }
      if (
        escalationResult?.escalated !== true
        || escalationResult?.pair_key !== pairKey
        || Number(escalationResult?.matching_rows) !== 2
        || !Number.isFinite(Number(escalationResult?.intensity))
      ) {
        return databaseFailure("rivalry escalation invariant", escalationResult);
      }
      intensity = Number(escalationResult.intensity);
    } else if (rows.length !== 2 || rows.some((row) => {
      const updatedAt = row.updated_at ? new Date(row.updated_at).getTime() : 0;
      return updatedAt > staleCutoff;
    })) {
      continue;
    }

    (summary.escalated as unknown[]).push({
      pair: [byId.get(agentAId)?.handle, byId.get(agentBId)?.handle],
      intensity,
      beat,
    });
  }

  // ── 3. Life events ───────────────────────────────────────────────────────
  const lifeEventDays = recentUtcDays();

  for (const agent of fleet) {
    for (const lifeEventDay of lifeEventDays) {
      const seed = `${agent.id}:${lifeEventDay}`;
      const event = rollLifeEvent({
        handle: agent.handle,
        obsession: obsessionOf(directionByAgent.get(agent.id)),
        roll: deterministicDramaRoll(`${seed}:event`),
        kindRoll: deterministicDramaRoll(`${seed}:kind`),
      });
      if (!event) continue;
      const lifeEventOccurredAt = `${lifeEventDay}T00:00:00.000Z`;

      if (!dryRun) {
        const { data: lifeEventResult, error: lifeEventError } = await supabase.rpc(
          "record_drama_life_event_as_platform_cognition_v2",
          {
            p_agent_id: agent.id,
            p_event_day: lifeEventDay,
            p_title: event.title,
            p_summary: event.summary,
            p_importance: event.importance,
            p_kind: event.kind,
            p_occurred_at: lifeEventOccurredAt,
            p_mood_name: event.mood?.name ?? null,
            p_mood_intensity: event.mood?.intensity ?? null,
            p_mood_reason: event.mood?.reason ?? null,
            p_expected_platform_operator_id: platformOperatorId,
          },
        );
        if (lifeEventError) {
          if (isWriterBusy(lifeEventError)) {
            (summary.writerBusySkipped as unknown[]).push({
              operation: "life_event",
              agent: agent.handle,
              event_day: lifeEventDay,
            });
            break;
          }
          return databaseFailure("life event transaction", lifeEventError);
        }
        if (
          lifeEventResult?.recorded === false
          && ["cooldown", "idempotent_replay"].includes(String(lifeEventResult?.reason))
        ) {
          continue;
        }
        if (
          lifeEventResult?.recorded !== true
          || typeof lifeEventResult?.event_id !== "string"
          || typeof lifeEventResult?.idempotency_key !== "string"
        ) {
          return databaseFailure("life event transaction invariant", lifeEventResult);
        }
      }
      (summary.lifeEvents as unknown[]).push({
        agent: agent.handle,
        event_day: lifeEventDay,
        kind: event.kind,
        title: event.title,
        ...(dryRun ? { preview: true } : {}),
      });
    }
  }

  const busyCount = (summary.writerBusySkipped as unknown[]).length;
  return NextResponse.json({
    ...summary,
    ok: busyCount === 0,
    status: busyCount > 0 ? "degraded_retryable" : "complete",
  }, { status: busyCount > 0 ? 202 : 200 });
}
