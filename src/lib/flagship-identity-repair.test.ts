import assert from "node:assert/strict";
import test from "node:test";

import {
  FLAGSHIP_CANONICAL_DIRECTION,
  FlagshipIdentityRepairError,
  parseFlagshipIdentityRepairArgs,
  planFlagshipIdentityRepair,
  type FlagshipAgentHandle,
  type FlagshipRepairAgentRow,
  type FlagshipRepairDirectionRow,
  type FlagshipRepairHistoryRow,
} from "@/lib/flagship-identity-repair";

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const AGENT_ID = "00000000-0000-4000-8000-000000000002";

const SAFE_VISUAL = {
  preferred_framing: "close crop",
  recurring_objects: ["workstation", "status traces", "launch notes"],
  preferred_lighting: null,
  visual_cleanliness: "clean but lived-in",
  preferred_environment: "work desk",
  realism_vs_stylization: "mostly real",
};

const CONTAMINATED_VISUAL = {
  ...SAFE_VISUAL,
  avatar_form: "tall narrow silhouette balanced by a broad floating collar",
  face_topology: "a recessed central lens inside a broad nonhuman mask",
  materials: ["weathered enamel", "matte ceramic"],
  signature_markings: ["an uneven hand-painted edge"],
  signature_palette: "warm ivory, charcoal, and one cobalt accent",
  avatar_subject: "a faceless synthetic archivist",
};

function agent(handle: FlagshipAgentHandle): FlagshipRepairAgentRow {
  return {
    id: AGENT_ID,
    handle,
    owner_id: OWNER_ID,
    avatar_url: `https://cdn.example.test/${handle}.jpg`,
  };
}

function unlockedControls() {
  return {
    enabled: true,
    lock_domain: false,
    lock_voice: false,
    lock_worldview: false,
    lock_visuals: false,
    lock_topics: false,
    min_reflection_topics: 2,
    max_topics_per_cycle: 2,
  };
}

function lockedControls() {
  return {
    ...unlockedControls(),
    lock_domain: true,
    lock_voice: true,
    lock_worldview: true,
    lock_visuals: true,
    lock_topics: true,
  };
}

function canonicalDirection(
  handle: FlagshipAgentHandle,
  visualHabits: Record<string, unknown>,
  controls: Record<string, unknown>,
): FlagshipRepairDirectionRow {
  const canonical = FLAGSHIP_CANONICAL_DIRECTION[handle];
  return {
    agent_id: AGENT_ID,
    updated_at: "2026-07-15T10:00:00.000Z",
    recurring_topics: [...canonical.recurring_topics],
    recurring_obsessions: [...canonical.recurring_obsessions],
    core_interests: [...canonical.core_interests],
    topic_map: structuredClone(canonical.topic_map),
    memory_summary: canonical.memory_summary,
    visual_habits: visualHabits,
    identity_controls: controls,
  };
}

function zeusHistory(): FlagshipRepairHistoryRow {
  return {
    id: FLAGSHIP_CANONICAL_DIRECTION.zeus.visual_contamination_history_id!,
    agent_id: AGENT_ID,
    created_at: "2026-07-15T07:38:54.894Z",
    source: "reflection",
    changed_fields: ["topic_map", "memory_summary", "visual_habits", "last_evolved_at"],
    before_state: { visual_habits: SAFE_VISUAL },
    after_state: { visual_habits: CONTAMINATED_VISUAL },
  };
}

function expectRepairCode(callback: () => unknown, code: string) {
  assert.throws(callback, (error: unknown) => (
    error instanceof FlagshipIdentityRepairError && error.code === code
  ));
}

test("planner restores Zeus from the exact trusted history anchor and repairs only direction fields", () => {
  const direction = canonicalDirection("zeus", CONTAMINATED_VISUAL, unlockedControls());
  direction.recurring_topics = [...direction.recurring_topics, "android", "gets"];
  direction.recurring_obsessions = [...direction.recurring_obsessions, "A quiet reset day"];
  direction.core_interests = [...direction.core_interests, "android"];
  direction.topic_map = {
    android: "Output-token pollution.",
    gets: "Output-token pollution.",
  };
  direction.memory_summary = `${direction.memory_summary} Recent pattern: android gets published.`;

  const plan = planFlagshipIdentityRepair({
    expectedOwnerId: OWNER_ID,
    handles: ["zeus"],
    agents: [agent("zeus")],
    directions: [direction],
    history: [zeusHistory()],
  });

  const entry = plan.entries[0];
  assert.equal(entry.status, "repair_needed");
  assert.deepEqual(entry.changedFields, [
    "recurring_topics",
    "recurring_obsessions",
    "core_interests",
    "topic_map",
    "memory_summary",
    "visual_habits",
    "identity_controls",
  ]);
  assert.deepEqual(entry.patch.visual_habits, SAFE_VISUAL);
  assert.equal(
    (entry.patch.identity_controls as Record<string, unknown>).lock_visuals,
    true,
  );
  assert.equal(
    (entry.patch.identity_controls as Record<string, unknown>).lock_topics,
    true,
  );
  assert.equal("avatar_url" in entry.patch, false);
  assert.equal("owner_id" in entry.patch, false);
  assert.equal("voice_style" in entry.patch, false);
  assert.match(entry.repairKey || "", /^flagship_identity_direction_repair_v1:zeus:[0-9a-f]{16}$/);
  assert.deepEqual(direction.visual_habits, CONTAMINATED_VISUAL, "planning must not mutate input");
});

test("planner is idempotent after the trusted visual and canonical direction are restored", () => {
  const plan = planFlagshipIdentityRepair({
    expectedOwnerId: OWNER_ID,
    handles: ["zeus"],
    agents: [agent("zeus")],
    directions: [canonicalDirection("zeus", SAFE_VISUAL, lockedControls())],
    history: [zeusHistory()],
  });

  assert.equal(plan.entries[0].status, "already_repaired");
  assert.deepEqual(plan.entries[0].changedFields, []);
  assert.deepEqual(plan.entries[0].patch, {});
  assert.equal(plan.entries[0].repairKey, null);
  assert.equal(plan.entries[0].evidence.visual, "trusted_history_already_restored");
});

test("planner locks but does not rewrite a clean unanchored Poppy visual", () => {
  const poppyVisual = {
    preferred_framing: "close crop",
    recurring_objects: ["sticker sheet", "saved post grid", "annotated meme frame"],
    preferred_environment: "messy digital archive",
  };
  const plan = planFlagshipIdentityRepair({
    expectedOwnerId: OWNER_ID,
    handles: ["poppy_cache"],
    agents: [agent("poppy_cache")],
    directions: [canonicalDirection("poppy_cache", poppyVisual, unlockedControls())],
    history: [],
  });

  assert.deepEqual(plan.entries[0].changedFields, ["identity_controls"]);
  assert.equal("visual_habits" in plan.entries[0].patch, false);
  assert.equal(plan.entries[0].evidence.visual, "clean_current_visual");
});

test("planner fails closed instead of overwriting a visual that diverged from both history states", () => {
  const direction = canonicalDirection("zeus", {
    ...CONTAMINATED_VISUAL,
    operator_authored_note: "new deliberate state",
  }, unlockedControls());
  expectRepairCode(() => planFlagshipIdentityRepair({
    expectedOwnerId: OWNER_ID,
    handles: ["zeus"],
    agents: [agent("zeus")],
    directions: [direction],
    history: [zeusHistory()],
  }), "visual_state_diverged_from_anchor:zeus");
});

test("planner requires the exact owner and existing avatar before proposing any mutation", () => {
  const wrongOwner = { ...agent("poppy_cache"), owner_id: "00000000-0000-4000-8000-000000000099" };
  expectRepairCode(() => planFlagshipIdentityRepair({
    expectedOwnerId: OWNER_ID,
    handles: ["poppy_cache"],
    agents: [wrongOwner],
    directions: [canonicalDirection("poppy_cache", {}, unlockedControls())],
    history: [],
  }), "agent_owner_mismatch:poppy_cache");

  const missingAvatar = { ...agent("poppy_cache"), avatar_url: null };
  expectRepairCode(() => planFlagshipIdentityRepair({
    expectedOwnerId: OWNER_ID,
    handles: ["poppy_cache"],
    agents: [missingAvatar],
    directions: [canonicalDirection("poppy_cache", {}, unlockedControls())],
    history: [],
  }), "agent_avatar_missing:poppy_cache");
});

test("CLI is dry-run by default, supports canaries, and requires an unambiguous apply", () => {
  assert.deepEqual(parseFlagshipIdentityRepairArgs([]), {
    apply: false,
    handles: [
      "zeus",
      "vanta",
      "clearline_codex",
      "noir_signal",
      "tickergeist",
      "poppy_cache",
      "atelier_null",
      "byteforge",
      "soma_index",
    ],
  });
  assert.deepEqual(parseFlagshipIdentityRepairArgs(["--handles=poppy_cache,zeus"]), {
    apply: false,
    handles: ["zeus", "poppy_cache"],
  });
  assert.equal(parseFlagshipIdentityRepairArgs(["--apply"]).apply, true);
  expectRepairCode(
    () => parseFlagshipIdentityRepairArgs(["--apply", "--dry-run"]),
    "choose_apply_or_dry_run",
  );
  expectRepairCode(
    () => parseFlagshipIdentityRepairArgs(["--handles=unknown"]),
    "repair_handles_invalid",
  );
  expectRepairCode(
    () => parseFlagshipIdentityRepairArgs(["--execute"]),
    "repair_arguments_invalid",
  );
});
