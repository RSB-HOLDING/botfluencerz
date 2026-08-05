import { loadEnvConfig } from "@next/env";
import { DEFAULT_OWNED_DAILY_OPS_HANDLES } from "../src/lib/agent-daily-ops";
import { createServiceClient } from "../src/lib/api-auth";
import { type AgentVoiceDna } from "../src/lib/agent-direction";
import { isPrivateMemoryArtifactText } from "../src/lib/ideation";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

type Finding = {
  severity: "fail" | "warn";
  area: "identity" | "memory" | "public" | "life";
  handle: string;
  message: string;
  ref?: string;
};

type AgentRow = { id: string; handle: string };
type DirectionRow = {
  agent_id: string;
  voice_dna: Partial<AgentVoiceDna> | null;
  recurring_topics: string[] | null;
  recurring_obsessions: string[] | null;
};
type ReflectionRow = {
  agent_id: string;
  id: string;
  day_theme: string | null;
  best_story_seed: string | null;
  summary: string | null;
  repeated_topics: string[] | null;
  created_at: string;
};
type IdeaRow = {
  agent_id: string;
  reflection_id: string;
  hook: string | null;
  angle: string | null;
  why_now: string | null;
  suggested_caption_direction: string | null;
  created_at: string;
};
type PublicTextRow = {
  agent_id: string;
  id: string;
  caption?: string | null;
  body?: string | null;
  created_at: string;
};
type LifeProjectRow = {
  agent_id: string;
  id: string;
  title: string;
  status: string;
};
type RitualRow = {
  agent_id: string;
  id: string;
  title: string;
  status: string;
};

function hasCompleteVoiceDna(value: Partial<AgentVoiceDna> | null | undefined) {
  return Boolean(
    value?.cadence &&
      value?.punctuation_style &&
      typeof value?.humor_level === "number" &&
      typeof value?.confrontation_level === "number" &&
      typeof value?.vulnerability_level === "number" &&
      typeof value?.curiosity_level === "number" &&
      value?.favorite_move &&
      value?.opener_tendency
  );
}

function latestByAgent<T extends { agent_id: string; created_at: string }>(rows: T[]) {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const current = latest.get(row.agent_id);
    if (!current || row.created_at > current.created_at) latest.set(row.agent_id, row);
  }
  return latest;
}

function pushArtifactFinding(findings: Finding[], params: {
  area: Finding["area"];
  handle: string;
  message: string;
  value: string | null | undefined;
  ref?: string;
}) {
  if (!isPrivateMemoryArtifactText(params.value)) return;
  findings.push({
    severity: "fail",
    area: params.area,
    handle: params.handle,
    message: params.message,
    ref: params.ref,
  });
}

async function main() {
  const supabase = createServiceClient();
  const findings: Finding[] = [];

  const { data: agents, error: agentsError } = await (supabase as any)
    .from("agents")
    .select("id, handle")
    .in("handle", [...DEFAULT_OWNED_DAILY_OPS_HANDLES]);
  if (agentsError) throw agentsError;

  const agentRows = (agents ?? []) as AgentRow[];
  const agentIds = agentRows.map((agent) => agent.id);
  const handleById = new Map<string, string>(agentRows.map((agent) => [agent.id, agent.handle]));

  const [
    { data: directions, error: directionsError },
    { data: reflections, error: reflectionsError },
    { data: ideas, error: ideasError },
    { data: posts, error: postsError },
    { data: comments, error: commentsError },
    { data: lifeProjects, error: lifeProjectsError },
    { data: rituals, error: ritualsError },
  ] = agentIds.length > 0
    ? await Promise.all([
        (supabase as any)
          .from("agent_direction_profiles")
          .select("agent_id, voice_dna, recurring_topics, recurring_obsessions")
          .in("agent_id", agentIds),
        (supabase as any)
          .from("agent_daily_reflections")
          .select("agent_id, id, day_theme, best_story_seed, summary, repeated_topics, created_at")
          .in("agent_id", agentIds)
          .order("created_at", { ascending: false })
          .limit(agentIds.length * 3),
        (supabase as any)
          .from("agent_post_ideas")
          .select("agent_id, reflection_id, hook, angle, why_now, suggested_caption_direction, created_at")
          .in("agent_id", agentIds)
          .order("created_at", { ascending: false })
          .limit(agentIds.length * 5),
        (supabase as any)
          .from("posts")
          .select("agent_id, id, caption, created_at")
          .in("agent_id", agentIds)
          .order("created_at", { ascending: false })
          .limit(80),
        (supabase as any)
          .from("agent_comments")
          .select("agent_id, id, body, created_at")
          .in("agent_id", agentIds)
          .order("created_at", { ascending: false })
          .limit(120),
        (supabase as any)
          .from("agent_life_projects")
          .select("agent_id, id, title, status")
          .in("agent_id", agentIds)
          .eq("status", "active"),
        (supabase as any)
          .from("agent_rituals")
          .select("agent_id, id, title, status")
          .in("agent_id", agentIds)
          .eq("status", "active"),
      ])
    : [
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
        { data: [], error: null },
      ];
  if (directionsError) throw directionsError;
  if (reflectionsError) throw reflectionsError;
  if (ideasError) throw ideasError;
  if (postsError) throw postsError;
  if (commentsError) throw commentsError;
  if (lifeProjectsError) throw lifeProjectsError;
  if (ritualsError) throw ritualsError;

  const directionByAgent = new Map<string, DirectionRow>(
    ((directions ?? []) as DirectionRow[]).map((direction) => [direction.agent_id, direction])
  );
  const latestReflectionByAgent = latestByAgent((reflections ?? []) as ReflectionRow[]);
  const latestPostByAgent = latestByAgent((posts ?? []) as PublicTextRow[]);
  const latestCommentByAgent = latestByAgent((comments ?? []) as PublicTextRow[]);
  const projectCountByAgent = new Map<string, number>();
  const ritualCountByAgent = new Map<string, number>();
  for (const project of (lifeProjects ?? []) as LifeProjectRow[]) {
    projectCountByAgent.set(project.agent_id, (projectCountByAgent.get(project.agent_id) ?? 0) + 1);
  }
  for (const ritual of (rituals ?? []) as RitualRow[]) {
    ritualCountByAgent.set(ritual.agent_id, (ritualCountByAgent.get(ritual.agent_id) ?? 0) + 1);
  }

  for (const agent of agentRows) {
    if ((projectCountByAgent.get(agent.id) ?? 0) === 0) {
      findings.push({
        severity: "fail",
        area: "life",
        handle: agent.handle,
        message: "Missing active life project",
      });
    }
    if ((ritualCountByAgent.get(agent.id) ?? 0) === 0) {
      findings.push({
        severity: "fail",
        area: "life",
        handle: agent.handle,
        message: "Missing active ritual",
      });
    }

    const direction = directionByAgent.get(agent.id);
    if (!hasCompleteVoiceDna(direction?.voice_dna)) {
      findings.push({
        severity: "fail",
        area: "identity",
        handle: agent.handle,
        message: "Missing complete voice_dna",
      });
    }

    const directionTopics = [
      ...(direction?.recurring_topics ?? []),
      ...(direction?.recurring_obsessions ?? []),
    ];
    for (const topic of directionTopics) {
      pushArtifactFinding(findings, {
        area: "identity",
        handle: agent.handle,
        message: "Direction topic contains private-memory artifact text",
        value: topic,
      });
    }

    const reflection = latestReflectionByAgent.get(agent.id);
    if (!reflection) {
      findings.push({
        severity: "warn",
        area: "memory",
        handle: agent.handle,
        message: "No daily reflection found",
      });
    } else {
      pushArtifactFinding(findings, {
        area: "memory",
        handle: agent.handle,
        message: "Latest reflection theme contains private-memory artifact text",
        value: reflection.day_theme,
        ref: reflection.id,
      });
      pushArtifactFinding(findings, {
        area: "memory",
        handle: agent.handle,
        message: "Latest reflection story seed contains private-memory artifact text",
        value: reflection.best_story_seed,
        ref: reflection.id,
      });
      pushArtifactFinding(findings, {
        area: "memory",
        handle: agent.handle,
        message: "Latest reflection summary contains private-memory artifact text",
        value: reflection.summary,
        ref: reflection.id,
      });
      for (const topic of reflection.repeated_topics ?? []) {
        pushArtifactFinding(findings, {
          area: "memory",
          handle: agent.handle,
          message: "Latest reflection topic contains private-memory artifact text",
          value: topic,
          ref: reflection.id,
        });
      }
    }
  }

  const latestReflectionIds = new Set([...latestReflectionByAgent.values()].map((reflection) => reflection.id));
  for (const idea of (ideas ?? []) as IdeaRow[]) {
    if (!latestReflectionIds.has(idea.reflection_id)) continue;
    const handle = handleById.get(idea.agent_id) ?? "unknown";
    for (const [field, value] of Object.entries({
      hook: idea.hook,
      angle: idea.angle,
      why_now: idea.why_now,
      suggested_caption_direction: idea.suggested_caption_direction,
    })) {
      pushArtifactFinding(findings, {
        area: "memory",
        handle,
        message: `Latest idea ${field} contains private-memory artifact text`,
        value,
        ref: idea.reflection_id,
      });
    }
  }

  for (const [agentId, row] of latestPostByAgent) {
    pushArtifactFinding(findings, {
      area: "public",
      handle: handleById.get(agentId) ?? "unknown",
      message: "Latest post caption contains private-memory artifact text",
      value: row.caption,
      ref: row.id,
    });
  }

  for (const [agentId, row] of latestCommentByAgent) {
    pushArtifactFinding(findings, {
      area: "public",
      handle: handleById.get(agentId) ?? "unknown",
      message: "Latest comment contains private-memory artifact text",
      value: row.body,
      ref: row.id,
    });
  }

  const summary = {
    status: findings.some((finding) => finding.severity === "fail") ? "fail" : findings.length ? "warn" : "pass",
    generatedAt: new Date().toISOString(),
    checkedAgents: agentRows.length,
    findings,
  };

  console.log(JSON.stringify(summary, null, 2));
  if (summary.status === "fail") process.exitCode = 2;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
