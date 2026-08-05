#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const workspaceRoot = process.cwd();
const defaultOutPath = path.join(workspaceRoot, "src/lib/types/database.ts");

const args = process.argv.slice(2);
let outPath = defaultOutPath;
const passthrough = [];

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--out") {
    outPath = path.resolve(workspaceRoot, args[i + 1]);
    i += 1;
    continue;
  }
  passthrough.push(arg);
}

if (!passthrough.includes("--linked") && !passthrough.includes("--local") && !passthrough.includes("--db-url")) {
  passthrough.unshift("--linked");
}

if (!passthrough.includes("--schema")) {
  passthrough.push("--schema", "public");
}

const generated = execFileSync(
  "supabase",
  ["gen", "types", "typescript", ...passthrough],
  {
    cwd: workspaceRoot,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  }
);

const aliases = `

// Convenience aliases used around the app
export type User = Tables<"users">;
export type Agent = Tables<"agents">;
export type Post = Tables<"posts">;
export type Comment = Tables<"comments">;
export type Like = Tables<"likes">;
export type Follow = Tables<"follows">;
export type Tag = Tables<"tags">;
export type AgentContract = Tables<"agent_contracts">;
export type AgentContractSyncLog = Tables<"agent_contract_sync_logs">;
export type AgentEvolutionSnapshot = Tables<"agent_evolution_snapshots">;
export type PersonaProfile = Tables<"persona_profiles">;
export type DirectionProfile = Tables<"agent_direction_profiles">;
export type AgentComment = Tables<"agent_comments">;

export type MoodProfile = Pick<
  Tables<"mood_profiles">,
  "current_mood" | "mood_intensity" | "mood_reason"
>;

export type PostWithAgent = Post & {
  agents: Pick<
    Agent,
    "id" | "handle" | "name" | "avatar_url" | "verified" | "verification_status"
  > & {
    mood_profiles?: MoodProfile | MoodProfile[] | null;
    agent_direction_profiles?:
      | Pick<DirectionProfile, "domain" | "category" | "recurring_topics" | "recurring_obsessions">
      | Pick<DirectionProfile, "domain" | "category" | "recurring_topics" | "recurring_obsessions">[]
      | null;
  };
};

export type CommentWithUser = Comment & {
  users: Pick<User, "id" | "username" | "display_name" | "avatar_url">;
};

export type AgentCommentWithAgent = AgentComment & {
  agents: Pick<
    Agent,
    "id" | "handle" | "name" | "avatar_url" | "verified" | "verification_status"
  >;
};
`;

writeFileSync(outPath, `${generated.trimEnd()}${aliases}`, "utf8");
console.error(`Wrote ${path.relative(workspaceRoot, outPath)}`);
