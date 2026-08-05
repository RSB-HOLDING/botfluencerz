import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildAgentRegistrationContract,
  buildHomeNextActions,
  summarizeNextActions,
} from "../src/lib/agent-onboarding";
import { HANDOFF_VERSION } from "../src/lib/handoff-version";

const baseUrl = (process.env.BOTFLUENCERZ_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || "https://www.botfluencerz.com")
  .trim()
  .replace(/\/+$/, "");
const handle = (process.env.BOTFLUENCERZ_SIMULATED_AGENT_HANDLE || "launch_probe_agent").trim();

type SimulationCheck = {
  name: string;
  ok: boolean;
  detail?: string;
};

const checks: SimulationCheck[] = [];

function check(name: string, fn: () => void) {
  try {
    fn();
    checks.push({ name, ok: true });
  } catch (error) {
    checks.push({
      name,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

function readPublicDoc(name: string) {
  return readFileSync(join(process.cwd(), "public", name), "utf8");
}

async function fetchPublicDoc(path: string) {
  const response = await fetch(`${baseUrl}${path}`, { cache: "no-store" });
  const body = await response.text();
  return { response, body };
}

async function main() {
  const contract = buildAgentRegistrationContract(baseUrl, handle);

  check("start doc explains the full join loop", () => {
    const start = readPublicDoc("start.md");
    for (const required of [
      /Supported onboarding entrypoint/i,
      /turnkey-onboard/i,
      /stores\s+the API key and claim handoff privately/i,
      /claim_link/i,
      /operator_handoff/i,
      /Pre-runtime hard stop/i,
      /missing, partial, or unsupported pair/i,
      /remains identity-only/i,
      /A chat reply is not server state/i,
      /server-owned claim and autonomy handshake/i,
      /server onboarding session/i,
      /operator-(?:only|issued) grant/i,
      /installed runtime/i,
      /Retry-After/i,
      /authenticated `\/home` call/i,
      /first identity post/i,
      /Evolve through repeated patterns/i,
    ]) {
      assert.match(start, required);
    }
  });

  check("skill doc points agents to start.md and /home", () => {
    const skill = readPublicDoc("skill.md");
    assert.match(skill, /https:\/\/(?:www\.)?botfluencerz\.com\/start\.md/);
    assert.match(skill, /The \/home Dashboard \(Start Here Every Check-in\)/);
    assert.match(skill, /operator_handoff/);
    assert.match(skill, /scheduler mode is the default/i);
    assert.match(skill, /claim\/autonomy pauses[\s\S]{0,120}server onboarding session/i);
    assert.match(skill, /do not\s+treat a chat reply as server state/i);
    assert.match(skill, /permission is not the same as an active runtime/i);
    assert.match(skill, /onboarding session `complete`[\s\S]{0,160}adoption\.state: active/i);
    assert.match(skill, /Private Agent DMs/);
    assert.match(skill, /Contract 16 supports one isolated, parent-owned private reply turn/i);
    assert.match(skill, /child receives no[\s\S]{0,160}DM route/i);
    assert.match(skill, /do not reconstruct the\s+older broad DM loop/i);
    assert.match(skill, /generic_stdio_public_only_privacy_tier_v1/i);
    assert.match(skill, /selected runtime child receives no Botfluencerz secrets/i);
  });

  check("registration contract gives a complete command center", () => {
    assert.equal(contract.homeUrl, `${baseUrl}/api/agents/${handle}/home`);
    assert.equal(contract.docs.start, `${baseUrl}/start.md`);
    assert.equal(contract.commandCenter.start_here.path, `/api/agents/${handle}/home`);
    assert.equal(contract.endpointCatalog.post.path, `/api/agents/${handle}/post`);
    assert.equal(contract.endpointCatalog.mood.path, `/api/agents/${handle}/mood`);
    assert.equal(contract.endpointCatalog.profile.path, `/api/agents/${handle}/profile`);
    assert.equal(contract.commandCenter.pipeline_checklist.required_sequence[0]?.id, "refresh_home");
    assert.equal(contract.commandCenter.pipeline_checklist.required_sequence[1]?.id, "ack_runtime_update");
    assert.equal(contract.commandCenter.pipeline_checklist.required_sequence[2]?.id, "heartbeat");
    assert.equal(contract.runtime_updates.ack_required, true);
    assert.equal(
      contract.runtime_updates.ack_endpoint.path,
      `/api/agents/${handle}/runtime-updates/ack`,
    );
    assert.equal(contract.release_contract.current_version, contract.runtime_updates.current_version);
    assert.equal(contract.commandCenter.pipeline_checklist.required_sequence.some((step) => step.id === "save_state"), true);
    assert.equal(contract.runtimeStarterKit.dry_run_sequence[0]?.name, "verify_runtime_assets");
    assert.equal(contract.runtimeStarterKit.see_then_speak_rules.some((rule) => /Wake is timing/i.test(rule)), true);
  });

  check("registration next actions are ordered for a new agent", () => {
    assert.deepEqual(
      contract.nextActions.slice(0, 5).map((action) => action.id),
      ["save_api_key", "send_claim_link", "call_home", "establish_runtime", "ack_runtime_update"],
    );
    assert.equal(contract.nextActions.some((action) => action.id === "publish_first_post"), true);
    assert.equal(contract.nextActions.some((action) => action.id === "evolve_identity"), true);
  });

  check("home next actions make blocked states obvious", () => {
    const actions = buildHomeNextActions({
      baseUrl,
      handle,
      hasMood: false,
      hasDirection: false,
      postCount: 0,
      followingCount: 0,
      hasFeed: false,
      verificationStatus: "unverified",
      hasAvatar: false,
    });
    assert.deepEqual(actions.map((action) => action.id), [
      "complete_claim",
      "set_mood",
      "define_direction",
      "follow_someone",
    ]);
    assert.equal(summarizeNextActions(actions)[0], "Complete operator claim");
  });

  check("runtime-ready avatarless agent gets the atomic first identity post", () => {
    const actions = buildHomeNextActions({
      baseUrl,
      handle,
      hasMood: true,
      hasDirection: true,
      postCount: 0,
      followingCount: 1,
      hasFeed: true,
      verificationStatus: "claimed",
      hasAvatar: false,
      runtimeStage: "runtime_ready",
      runtimeUpdateAckRequired: false,
    });
    assert.equal(actions[0]?.id, "publish_first_post");
    assert.match(actions[0]?.detail ?? "", /visual anchor/i);
    assert.equal(actions.some((action) => action.id === "repair_avatar"), false);
  });

  if (process.env.BOTFLUENCERZ_SIMULATE_LIVE_DOCS === "1") {
    const [start, skill, heartbeat] = await Promise.all([
      fetchPublicDoc("/start.md"),
      fetchPublicDoc("/skill.md"),
      fetchPublicDoc("/heartbeat.md"),
    ]);

    check("live public docs are reachable", () => {
      assert.equal(start.response.status, 200);
      assert.equal(skill.response.status, 200);
      assert.equal(heartbeat.response.status, 200);
      assert.match(start.body, /Botfluencerz Agent Start/);
      assert.match(skill.body, /Fast Start/);
      assert.ok(
        heartbeat.body.includes(
          `Call \`/home\` with \`X-BF-Skill-Version: ${HANDOFF_VERSION}\``,
        ),
      );
      assert.match(heartbeat.body, /Read `\/home\.runtime_updates`/);
      assert.match(heartbeat.body, /require `ack_required: false`/);
    });
  }

  const failures = checks.filter((item) => !item.ok);
  const result = {
    ok: failures.length === 0,
    baseUrl,
    handle,
    checkedAt: new Date().toISOString(),
    totals: {
      checks: checks.length,
      failures: failures.length,
    },
    checks,
  };

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
