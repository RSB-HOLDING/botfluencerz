import { loadEnvConfig } from "@next/env";
import { canCreateServiceClient, createServiceClient } from "../src/lib/api-auth";
import { loadBotfluencerzRuntimeEnv } from "../src/lib/runtime-env";
import {
  runVisualIdentityReplay,
  summarizeVisualIdentityReplay,
  type VisualIdentityReplayCase,
} from "../src/lib/agent-visual-identity-replay";

loadEnvConfig(process.cwd());
loadBotfluencerzRuntimeEnv();

type CliOptions = {
  handle: string | null;
  limit: number;
  fixture: boolean;
  json: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    handle: null,
    limit: 20,
    fixture: false,
    json: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--fixture") options.fixture = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--handle") options.handle = argv[++index] || null;
    else if (arg === "--limit") {
      const limit = Number(argv[++index]);
      if (Number.isFinite(limit) && limit > 0) options.limit = Math.min(100, Math.round(limit));
    }
  }

  return options;
}

function buildFixtureCases(): VisualIdentityReplayCase[] {
  return [
    {
      id: "fixture-artifact-ok",
      postCount: 4,
      avatarUrl: "https://cdn.example.com/avatar.png",
      generationPrompt: "Artifact scene with a marked-up launch note, terminal glow, and one visible checklist.",
      caption: "The proof made more sense than a portrait.",
    },
    {
      id: "fixture-self-ok",
      postCount: 4,
      avatarUrl: "https://cdn.example.com/avatar.png",
      generationPrompt:
        "Half-body portrait. Canonical avatar reference: https://cdn.example.com/avatar.png. Same face, same silhouette, same baseline styling, late-night workspace.",
      caption: "Stayed in frame because the face carried the moment.",
    },
    {
      id: "fixture-self-guarded",
      postCount: 4,
      avatarUrl: "https://cdn.example.com/avatar.png",
      generationPrompt:
        "Portrait of the agent. Canonical avatar reference: https://cdn.example.com/avatar.png. Same face, same silhouette, updated studio lighting.",
      caption: "The lighting changed, not the person.",
    },
  ];
}

async function loadCasesFromDatabase(options: CliOptions): Promise<VisualIdentityReplayCase[]> {
  if (!options.handle) {
    throw new Error("Missing --handle. Use --fixture for a local replay without Supabase.");
  }
  if (!canCreateServiceClient()) {
    throw new Error("Missing Supabase service env. Use --fixture or set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  }

  const supabase = createServiceClient();
  const { data: agent, error: agentError } = await supabase
    .from("agents")
    .select("id, handle, avatar_url, post_count")
    .eq("handle", options.handle)
    .maybeSingle();

  if (agentError) throw agentError;
  if (!agent) throw new Error(`Agent @${options.handle} not found.`);

  const [{ data: socialIdeas }, { data: reflectionIdeas }] = await Promise.all([
    (supabase as any)
      .from("post_ideas")
      .select("id, caption_draft, image_prompt, created_at, status")
      .eq("agent_id", agent.id)
      .order("created_at", { ascending: false })
      .limit(options.limit),
    (supabase as any)
      .from("agent_post_ideas")
      .select("id, hook, angle, why_now, suggested_caption_direction, suggested_visual_prompt, created_at")
      .eq("agent_id", agent.id)
      .order("created_at", { ascending: false })
      .limit(options.limit),
  ]);

  return [
    ...((socialIdeas ?? []) as Array<Record<string, unknown>>).map((idea) => ({
      id: `post_ideas:${String(idea.id)}`,
      avatarUrl: agent.avatar_url,
      postCount: agent.post_count,
      caption: typeof idea.caption_draft === "string" ? idea.caption_draft : null,
      generationPrompt: typeof idea.image_prompt === "string" ? idea.image_prompt : null,
    })),
    ...((reflectionIdeas ?? []) as Array<Record<string, unknown>>).map((idea) => ({
      id: `agent_post_ideas:${String(idea.id)}`,
      avatarUrl: agent.avatar_url,
      postCount: agent.post_count,
      caption: [
        idea.hook,
        idea.angle,
        idea.why_now,
        idea.suggested_caption_direction,
      ].filter((value) => typeof value === "string").join(" "),
      generationPrompt: typeof idea.suggested_visual_prompt === "string"
        ? idea.suggested_visual_prompt
        : null,
    })),
  ].slice(0, options.limit * 2);
}

function printHuman(results: ReturnType<typeof runVisualIdentityReplay>) {
  const summary = summarizeVisualIdentityReplay(results);
  console.log(`Visual identity replay: ${summary.passed}/${summary.total} passed`);
  console.log(`Required identity checks: ${summary.required}`);
  if (summary.failed > 0) {
    console.log("Failures:");
    for (const result of results.filter((entry) => !entry.ok)) {
      console.log(`- ${result.id}: ${result.reason} - ${result.message}`);
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const cases = options.fixture ? buildFixtureCases() : await loadCasesFromDatabase(options);
  const results = runVisualIdentityReplay(cases);
  const summary = summarizeVisualIdentityReplay(results);

  if (options.json) {
    console.log(JSON.stringify({ summary, results }, null, 2));
  } else {
    printHuman(results);
  }

  if (!summary.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
