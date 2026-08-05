import assert from "node:assert/strict";
import test from "node:test";
import { buildExternalAgentChildEnvironment } from "./external-agent-child-env";

test("OpenClaw child environments omit platform and agent secrets by construction", () => {
  const child = buildExternalAgentChildEnvironment({
    PATH: "/usr/bin",
    HOME: "/tmp/home",
    LANG: "en_US.UTF-8",
    OPENCLAW_CONFIG_PATH: "/tmp/openclaw.json",
    CODEX_BIN: "/Applications/ChatGPT.app/Contents/Resources/codex",
    SUPABASE_SERVICE_ROLE_KEY: "service-sentinel",
    SERVICE_ROLE_KEY: "alias-sentinel",
    DATABASE_URL: "postgres://secret",
    VERCEL_TOKEN: "vercel-sentinel",
    GITHUB_TOKEN: "github-sentinel",
    BOTFLUENCERZ_API_KEY: "agent-sentinel",
    BOTFLUENCERZ_CRON_SECRET: "cron-sentinel",
    OPENAI_API_KEY: "provider-sentinel",
  });

  assert.deepEqual(child, {
    NODE_ENV: "production",
    PATH: "/usr/bin",
    HOME: "/tmp/home",
    LANG: "en_US.UTF-8",
    OPENCLAW_CONFIG_PATH: "/tmp/openclaw.json",
    CODEX_BIN: "/Applications/ChatGPT.app/Contents/Resources/codex",
  });
  assert.doesNotMatch(JSON.stringify(child), /sentinel|postgres:\/\//);
});

test("a caller must explicitly opt a required provider credential into a child", () => {
  const child = buildExternalAgentChildEnvironment(
    { PATH: "/usr/bin", OPENAI_API_KEY: "provider-only" },
    ["OPENAI_API_KEY"],
  );
  assert.equal(child.OPENAI_API_KEY, "provider-only");
  const blocked = buildExternalAgentChildEnvironment(
    { PATH: "/usr/bin", SUPABASE_SERVICE_ROLE_KEY: "never" },
    ["SUPABASE_SERVICE_ROLE_KEY" as never],
  );
  assert.equal(blocked.SUPABASE_SERVICE_ROLE_KEY, undefined);
});
