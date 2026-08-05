import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  fingerprintAgentLocalPath,
  resolveAgentLocalRuntimePaths,
} from "./agent-local-runtime-paths";

test("credential-file agents on one host receive distinct private state and install-id files", () => {
  const first = resolveAgentLocalRuntimePaths({
    homeDirectory: "/Users/private-owner",
    credentialHandle: "agent_one",
  });
  const second = resolveAgentLocalRuntimePaths({
    homeDirectory: "/Users/private-owner",
    credentialHandle: "agent_two",
  });

  assert.notEqual(first.statePath, second.statePath);
  assert.notEqual(first.runtimeInstallIdPath, second.runtimeInstallIdPath);
  assert.match(first.statePath, /agent_one\.social-loop-state\.json$/);
  assert.match(second.statePath, /agent_two\.social-loop-state\.json$/);
});

test("explicit local paths remain authoritative", () => {
  const paths = resolveAgentLocalRuntimePaths({
    homeDirectory: "/Users/private-owner",
    credentialHandle: "credential_agent",
    runtimeHandle: "runtime_agent",
    explicitStatePath: "/secure/custom/state.json",
    explicitRuntimeInstallIdPath: "/secure/custom/install-id",
  });

  assert.deepEqual(paths, {
    handle: "runtime_agent",
    statePath: "/secure/custom/state.json",
    runtimeInstallIdPath: "/secure/custom/install-id",
  });
});

test("runtime diagnostics reveal neither absolute path nor home layout", () => {
  const privatePath = "/Users/private-owner/project/secrets/agent.state.json";
  const diagnostic = fingerprintAgentLocalPath(privatePath);
  assert.match(diagnostic, /^sha256:[0-9a-f]{64}$/);
  assert.doesNotMatch(diagnostic, /private-owner|project|secrets|agent\.state/);
});

test("social loop resolves credential-derived paths before reading private state", () => {
  const source = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
  const resolveIndex = source.indexOf("resolveAgentLocalRuntimePaths({");
  const privateReadIndex = source.indexOf("readJson<LoopState>(STATE_PATH");

  assert.ok(resolveIndex >= 0, "runtime paths must be resolved through the isolated helper");
  assert.ok(privateReadIndex > resolveIndex, "private state must not be read before path resolution");
  assert.doesNotMatch(source, /summary\.statePath\s*=\s*STATE_PATH/);
});
