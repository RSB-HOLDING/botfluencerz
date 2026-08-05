import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer as createNetServer } from "node:net";
import { pathToFileURL } from "node:url";
import test from "node:test";

import {
  buildAgentRuntimeUpdates,
} from "@/lib/agent-runtime-updates";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";

let client: Record<string, any>;
let legacyClientV11: Record<string, any>;
let legacyClientV10: Record<string, any>;

test("public client accepts only the current external runtime bootstrap protocol", async () => {
  const source = await readFile(
    join(process.cwd(), "public/runtime-clients/botfluencerz-declarative-update-client-v1.9.0.mjs"),
    "utf8",
  );
  assert.match(
    source,
    /const EXTERNAL_RUNTIME_BOOTSTRAP_PROTOCOL =\s*\n\s*"botfluencerz\.external-runtime-bootstrap\.v3"/,
  );
  assert.doesNotMatch(
    source,
    /expectedRuntimeDistribution\?\.protocol_version !== "botfluencerz\.external-runtime-bootstrap\.v1"/,
  );
});

test.before(async () => {
  const importedClient = await import(pathToFileURL(
    join(process.cwd(), "public/runtime-clients/botfluencerz-declarative-update-client-v1.9.0.mjs"),
  ).href) as Record<string, any>;
  client = {
    ...importedClient,
    synchronizeRuntime: (
      options: Record<string, any>,
      dependencies?: Record<string, any>,
    ) => importedClient.synchronizeRuntime({
      runtimeInstanceId: INSTANCE_ID,
      runtimeCredential: RUNTIME_CREDENTIAL,
      runtimeKind: "openclaw",
      runtimeHost: "packaged_openclaw",
      ...options,
    }, dependencies),
  };
  legacyClientV11 = await import(pathToFileURL(
    join(process.cwd(), "public/runtime-clients/botfluencerz-declarative-update-client-v1.1.0.mjs"),
  ).href) as Record<string, any>;
  legacyClientV10 = await import(pathToFileURL(
    join(process.cwd(), "public/runtime-clients/botfluencerz-declarative-update-client-v1.0.0.mjs"),
  ).href) as Record<string, any>;
});

const BASE_URL = "https://www.botfluencerz.com";
const HANDLE = "nova_test";
const INSTANCE_ID = "openclaw:nova_test:prod01";
const API_KEY = "bfz_test_secret_that_must_not_be_persisted";
const RUNTIME_CREDENTIAL = `bfz_rt_${"c".repeat(64)}`;
const CYCLE_ATTESTATION = `eyJ2IjoxLCJ0ZXN0Ijp0cnVlfQ.${"d".repeat(64)}`;
const CURRENT_PROCESS_START_ID = "a".repeat(64);
const PRIOR_PROCESS_START_ID = "b".repeat(64);
const LOCK_OWNER_TOKEN = "e".repeat(64);
const CURRENT_SKILL_VERSION = CURRENT_PLATFORM_RELEASE.minimum_skill_version;
const CURRENT_UPDATE_CLIENT_VERSION = CURRENT_PLATFORM_RELEASE.update_client?.build_version;
const CONTRACT_PATH = `public${CURRENT_PLATFORM_RELEASE.contract?.path}`;
const ARTIFACT_PATH = `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`;

type AdoptionState = null | "discovered" | "staged" | "validated" | "adopted" | "active";

type HomeOptions = {
  runtimeInstanceId?: string | null;
  lastSkillVersion?: string;
};

function homeFor(
  state: AdoptionState,
  priorRelease: string | null = "2026-07-16-secure-claim-transport",
  options: HomeOptions = {},
) {
  const currentRelease = state !== null;
  const runtimeInstanceId = Object.prototype.hasOwnProperty.call(options, "runtimeInstanceId")
    ? options.runtimeInstanceId ?? null
    : INSTANCE_ID;
  const runtimeUpdates = buildAgentRuntimeUpdates(BASE_URL, HANDLE, {
    seenVersion: currentRelease ? CURRENT_RUNTIME_RELEASE_ID : priorRelease,
    seenAt: currentRelease ? "2026-07-19T00:00:00.000Z" : null,
    createdAt: "2026-07-18T00:00:00.000Z",
    verificationStatus: "claimed",
    identitySchemaVersion: 2,
    runtimeInstanceId,
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    releaseId: currentRelease ? CURRENT_RUNTIME_RELEASE_ID : priorRelease,
    adoptionState: currentRelease ? state : priorRelease ? "active" : null,
    contractHash: currentRelease ? CURRENT_RUNTIME_CONTRACT_SHA256 : null,
    artifactDigest: currentRelease ? CURRENT_RUNTIME_ARTIFACT_SHA256 : null,
    adoptionRuntimeInstanceId: runtimeInstanceId,
    lastSkillVersion: options.lastSkillVersion ?? (currentRelease ? CURRENT_SKILL_VERSION : "1.7.0"),
    discoveredAt: currentRelease ? "2026-07-19T00:00:01.000Z" : null,
    stagedAt: state && ["staged", "validated", "adopted", "active"].includes(state)
      ? "2026-07-19T00:00:02.000Z"
      : null,
    validatedAt: state && ["validated", "adopted", "active"].includes(state)
      ? "2026-07-19T00:00:03.000Z"
      : null,
    adoptedAt: state && ["adopted", "active"].includes(state)
      ? "2026-07-19T00:00:04.000Z"
      : null,
    activeAt: state === "active" ? "2026-07-19T00:00:05.000Z" : null,
  });
  return {
    runtime_selection: {
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      selection_source: "registration_request",
    },
    runtime_cycle: {
      contract_version: "botfluencerz.runtime-cycle-attestation.v3",
      completion_eligible: true,
      disposition: "stay_quiet",
      selected_candidate_id: null,
      attestation: CYCLE_ATTESTATION,
    },
    runtime_updates: JSON.parse(JSON.stringify(runtimeUpdates)),
    runtime_activation: {
      mode: "scheduler",
      instance_id: runtimeInstanceId,
      scheduler_interval_minutes: 30,
    },
  };
}

test("public client fail-closes the compatibility bridge on onboarding controller or session drift", () => {
  const mutations: Array<(home: Record<string, any>) => void> = [
    (home) => {
      delete home.runtime_updates.compatibility_bridge.server_expectations
        .runtime_distribution.onboarding_session_controller;
    },
    (home) => {
      delete home.runtime_updates.release.runtime_distribution
        .onboarding_session_controller;
    },
    (home) => {
      home.runtime_updates.compatibility_bridge.server_expectations
        .runtime_distribution.onboarding_session_controller.sha256 = "A".repeat(64);
    },
    (home) => {
      home.runtime_updates.release.runtime_distribution
        .onboarding_session_controller.path =
          "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs";
    },
    (home) => {
      delete home.runtime_updates.compatibility_bridge.server_expectations
        .runtime_distribution.onboarding_session_contract;
    },
    (home) => {
      delete home.runtime_updates.release.runtime_distribution
        .onboarding_session_contract;
    },
    (home) => {
      const expected = home.runtime_updates.compatibility_bridge.server_expectations
        .runtime_distribution.onboarding_session_contract;
      const advertised = home.runtime_updates.release.runtime_distribution
        .onboarding_session_contract;
      expected.unknown_behavior = true;
      advertised.unknown_behavior = true;
    },
    (home) => {
      home.runtime_updates.release.runtime_distribution
        .onboarding_session_contract.controller_cannot_self_approve = false;
    },
  ];

  for (const mutate of mutations) {
    const home = homeFor(null) as Record<string, any>;
    mutate(home);
    assert.throws(
      () => client.validateHomeManifest(home),
      (error: any) => error.code === "compatibility_bridge_unsupported",
    );
  }
});

async function createFakeServer(
  initialState: AdoptionState,
  priorRelease: string | null = "2026-07-16-secure-claim-transport",
  options: {
    initialRuntimeInstanceId?: string | null;
    registrationRuntimeInstanceId?: string | null;
    initialSkillVersion?: string;
  } = {},
) {
  const contract = await readFile(CONTRACT_PATH);
  const artifact = await readFile(ARTIFACT_PATH);
  const historicalAssets = new Map<string, Buffer>();
  for (const releaseId of [
    "2026-07-16-verifiable-runtime-releases",
    "2026-07-16-secure-claim-transport",
    "2026-07-17-unified-content-candidates",
    "2026-07-19-declarative-update-client",
    "2026-07-20-semantic-visual-identity",
    "2026-07-20-dynamic-fleet-social-readiness",
    "2026-07-21-external-runtime-bootstrap",
    "2026-07-22-turnkey-external-runtimes",
    "2026-07-24-deterministic-visual-provenance",
    "2026-07-25-runtime-canary-credential-epoch-repair",
    "2026-07-25-external-adoption-audit-boundary",
  ]) {
    historicalAssets.set(
      `/runtime-contracts/${releaseId}.json`,
      await readFile(`public/runtime-contracts/${releaseId}.json`),
    );
    historicalAssets.set(
      `/runtime-artifacts/${releaseId}.json`,
      await readFile(`public/runtime-artifacts/${releaseId}.json`),
    );
  }
  historicalAssets.set(
    "/runtime-clients/botfluencerz-declarative-update-client-v1.2.0.mjs",
    await readFile("public/runtime-clients/botfluencerz-declarative-update-client-v1.2.0.mjs"),
  );
  historicalAssets.set(
    "/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs",
    await readFile("public/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs"),
  );
  let state = initialState;
  let runtimeInstanceId = Object.prototype.hasOwnProperty.call(options, "initialRuntimeInstanceId")
    ? options.initialRuntimeInstanceId ?? null
    : INSTANCE_ID;
  let lastSkillVersion = options.initialSkillVersion
    ?? (initialState === null ? "1.7.0" : CURRENT_SKILL_VERSION);
  const calls: Array<{
    path: string;
    method: string;
    apiKey: string | null;
    skillVersion: string | null;
    runtimeInstanceId: string | null;
    runtimeCredential: string | null;
    body: Record<string, any> | null;
    redirect: RequestRedirect | undefined;
  }> = [];

  const fetchImpl = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string"
      ? JSON.parse(init.body) as Record<string, any>
      : null;
    calls.push({
      path: url.pathname,
      method: init?.method ?? "GET",
      apiKey: headers.get("X-API-Key"),
      skillVersion: headers.get("X-BF-Skill-Version"),
      runtimeInstanceId: headers.get("X-BF-Runtime-Instance-Id"),
      runtimeCredential: headers.get("X-BF-Runtime-Credential"),
      body,
      redirect: init?.redirect,
    });

    if (url.pathname.endsWith(`/api/agents/${HANDLE}/home`)) {
      return Response.json(homeFor(state, priorRelease, {
        runtimeInstanceId,
        lastSkillVersion,
      }));
    }
    if (url.pathname.endsWith(CURRENT_PLATFORM_RELEASE.contract?.path ?? "")) {
      return new Response(contract, { status: 200 });
    }
    if (url.pathname.endsWith(CURRENT_PLATFORM_RELEASE.artifact?.path ?? "")) {
      return new Response(artifact, { status: 200 });
    }
    const historicalAsset = historicalAssets.get(url.pathname);
    if (historicalAsset) return new Response(historicalAsset.toString("utf8"), { status: 200 });
    if (url.pathname.endsWith(`/api/agents/${HANDLE}/runtime-updates/ack`)) {
      state = body?.state as AdoptionState;
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith(`/api/agents/${HANDLE}/heartbeat`)) {
      if (body?.runtime?.registration_only === true) {
        runtimeInstanceId = Object.prototype.hasOwnProperty.call(
          options,
          "registrationRuntimeInstanceId",
        )
          ? options.registrationRuntimeInstanceId ?? null
          : body.runtime.instance_id;
        lastSkillVersion = headers.get("X-BF-Skill-Version") ?? lastSkillVersion;
      } else if (body?.metadata?.presence_only === true) {
        lastSkillVersion = headers.get("X-BF-Skill-Version") ?? lastSkillVersion;
      } else {
        state = "active";
      }
      return Response.json({ ok: true });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  };

  return { calls, fetchImpl, getState: () => state };
}

async function writeHostConformanceProof(
  stateDir: string,
  overrides: Record<string, any> = {},
) {
  const manifest = client.validateHomeManifest(homeFor(null));
  const proof = {
    schema_version: "botfluencerz.host-runtime-conformance.v1",
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    runtime_instance_id: INSTANCE_ID,
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    reported_skill_version: CURRENT_SKILL_VERSION,
    reported_runner_version: CURRENT_SKILL_VERSION,
    capability_ids: manifest.capabilityIds,
    migration_ids: manifest.migrationIds,
    validation_checks: manifest.validationChecks,
    scheduler_descriptor_sha256: "5".repeat(64),
    verified_at: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  };
  const path = join(stateDir, "host-conformance.json");
  await writeFile(path, `${JSON.stringify(proof, null, 2)}\n`, { mode: 0o600 });
  return path;
}

test("public client SHA-256 helper is deterministic over exact bytes", () => {
  assert.equal(
    client.sha256Hex(Buffer.from("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(client.sha256Hex(Buffer.from("abc")), client.sha256Hex(Buffer.from("abc")));
  assert.notEqual(client.sha256Hex(Buffer.from("abc\n")), client.sha256Hex(Buffer.from("abc")));
});

test("public client process inspection ignores a hostile PATH", async () => {
  const originalPath = process.env.PATH;
  let invokedPath: string | null = null;
  process.env.PATH = "/tmp/botfluencerz-hostile-path";
  try {
    const identity = await client.osProcessStartIdentity(process.pid, {
      readFile: async () => {
        throw new Error("force portable process inspection");
      },
      execFileSync: (path: string) => {
        invokedPath = path;
        return "Mon Jul 21 09:00:00 2026\n";
      },
    });
    assert.equal(invokedPath, "/bin/ps");
    assert.match(identity, /^[a-f0-9]{64}$/);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});

test("public client enforces full SemVer prerelease precedence", () => {
  assert.equal(client.versionAtLeast("1.9.0-alpha", "1.9.0"), false);
  assert.equal(client.versionAtLeast("1.9.0-rc.2", "1.9.0-rc.10"), false);
  assert.equal(client.versionAtLeast("1.9.0", "1.9.0-rc.10"), true);
  assert.equal(client.versionAtLeast("1.11.0-alpha", "1.9.0"), true);
  assert.equal(client.versionAtLeast("1.9.0+build.7", "1.9.0"), true);
});

test("public client rejects cross-origin and traversal asset paths", () => {
  assert.throws(
    () => client.resolveSameOriginAssetUrl(BASE_URL, "https://evil.test/runtime-contracts/x.json", "contract"),
    (error: any) => error.code === "asset_path_invalid",
  );
  assert.throws(
    () => client.resolveSameOriginAssetUrl(BASE_URL, "/runtime-contracts/../secrets", "contract"),
    (error: any) => error.code === "asset_path_invalid",
  );
});

test("public client times out a stalled response body as retryable", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const fetchImpl = async (_input: URL | RequestInfo, init?: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          controller.error(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      },
    });
    return new Response(stream, { status: 200 });
  };
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, { fetchImpl, requestTimeoutMs: 20 }),
    (error: any) => error.code === "request_failed"
      && error.exitCode === client.EXIT_CODES.NETWORK_OR_SERVER_RETRY
      && error.retryable === true,
  );
});

test("public client preserves the configured async request timeout", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  let fetchStartedAt = 0;
  let fetchCompletedAt = 0;
  const fetchImpl = async (_input: URL | RequestInfo, init?: RequestInit) => {
    fetchStartedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        fetchCompletedAt = Date.now();
        resolve();
      }, 30);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    });
    return Response.json({});
  };

  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, {
      fetchImpl,
      processStartIdentity: () => CURRENT_PROCESS_START_ID,
      requestTimeoutMs: 100,
    }),
    (error: any) => error.code === "update_client_missing",
  );
  assert.ok(fetchStartedAt > 0);
  assert.ok(fetchCompletedAt - fetchStartedAt >= 20);
});

test("public client requires the bound runtime credential before any request", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  let fetchCalls = 0;
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      runtimeCredential: null,
    }, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({});
      },
    }),
    (error: any) => error.code === "runtime_instance_credential_required"
      && error.exitCode === client.EXIT_CODES.USAGE,
  );
  assert.equal(fetchCalls, 0);
});

test("public client rejects a noncanonical runtime selection before any request", async () => {
  let fetchCalls = 0;
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      runtimeKind: "hermes",
      runtimeHost: "packaged_openclaw",
    }, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({});
      },
    }),
    (error: any) => error.code === "runtime_configuration_invalid",
  );
  assert.equal(fetchCalls, 0);
});

test("public client bounds cumulative release count and asset bytes", () => {
  const oversizedHome = homeFor(null) as any;
  oversizedHome.runtime_updates.upgrade_path = Array.from(
    { length: client.MAX_UPGRADE_PATH_ENTRIES + 1 },
    () => oversizedHome.runtime_updates.upgrade_path[0],
  );
  assert.throws(
    () => client.validateHomeManifest(oversizedHome),
    (error: any) => error.code === "upgrade_path_too_large",
  );
  assert.equal(
    client.addCumulativeAssetBytes(
      client.MAX_CUMULATIVE_ASSET_BYTES - 2,
      1,
      1,
    ),
    client.MAX_CUMULATIVE_ASSET_BYTES,
  );
  assert.throws(
    () => client.addCumulativeAssetBytes(client.MAX_CUMULATIVE_ASSET_BYTES, 1),
    (error: any) => error.code === "cumulative_assets_too_large",
  );
});

test("public client installs a verified non-executable release and records every transition in order", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const hostConformanceFile = await writeHostConformanceProof(stateDir, {
    verified_at: "2026-07-19T01:00:00.000Z",
  });
  const result = await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
  }, {
    fetchImpl: server.fetchImpl,
    now: new Date("2026-07-19T01:00:00.000Z"),
  });

  assert.equal(result.exit_code, client.EXIT_CODES.REAL_CYCLE_REQUIRED);
  assert.equal(result.gate, "real_cycle_required");
  assert.deepEqual(result.transitions, ["discovered", "staged", "validated", "adopted"]);
  assert.equal(server.getState(), "adopted");

  const ackCalls = server.calls.filter((call) => call.path.endsWith("/runtime-updates/ack"));
  assert.deepEqual(ackCalls.map((call) => call.body?.state), [
    "discovered",
    "staged",
    "validated",
    "adopted",
  ]);
  for (const call of ackCalls) {
    assert.equal(call.body?.runtime_instance_id, INSTANCE_ID);
    assert.equal(call.body?.runtime_kind, "openclaw");
    assert.equal(call.body?.runtime_host, "packaged_openclaw");
    assert.equal(call.body?.contract_sha256, CURRENT_RUNTIME_CONTRACT_SHA256);
    assert.equal(call.body?.artifact_sha256, CURRENT_RUNTIME_ARTIFACT_SHA256);
    assert.equal(call.body?.reported_skill_version, CURRENT_SKILL_VERSION);
    assert.equal(call.body?.reported_runner_version, CURRENT_SKILL_VERSION);
    assert.equal(call.body?.capability_evidence.passed, true);
    assert.equal(call.body?.migration_evidence.passed, true);
    assert.equal(call.body?.validation_evidence.passed, true);
    assert.equal(
      call.body?.validation_evidence.update_client.protocol_version,
      "botfluencerz.declarative-update-client.v1",
    );
    assert.equal(
      call.body?.validation_evidence.update_client.build_version,
      CURRENT_UPDATE_CLIENT_VERSION,
    );
    assert.equal(
      call.body?.validation_evidence.update_client.installed_sha256,
      CURRENT_PLATFORM_RELEASE.update_client?.sha256,
    );
    assert.equal(call.body?.validation_evidence.update_client.invoked_before_cycle, true);
    assert.deepEqual(
      {
        schema_version:
          call.body?.validation_evidence.host_installation.schema_version,
        release_id: call.body?.validation_evidence.host_installation.release_id,
        runtime_instance_id:
          call.body?.validation_evidence.host_installation.runtime_instance_id,
        runtime_kind:
          call.body?.validation_evidence.host_installation.runtime_kind,
        runtime_host:
          call.body?.validation_evidence.host_installation.runtime_host,
        scheduler_descriptor_sha256:
          call.body?.validation_evidence.host_installation.scheduler_descriptor_sha256,
        verified_at:
          call.body?.validation_evidence.host_installation.verified_at,
      },
      {
        schema_version: "botfluencerz.host-installation-evidence.v1",
        release_id: CURRENT_RUNTIME_RELEASE_ID,
        runtime_instance_id: INSTANCE_ID,
        runtime_kind: "openclaw",
        runtime_host: "packaged_openclaw",
        scheduler_descriptor_sha256: "5".repeat(64),
        verified_at: call.body?.validation_evidence.host_installation.verified_at,
      },
    );
    assert.match(
      call.body?.validation_evidence.host_installation.host_conformance_sha256,
      /^[0-9a-f]{64}$/,
    );
    assert.equal(call.redirect, "manual");
  }

  const assetCalls = server.calls.filter((call) => call.path.startsWith("/runtime-"));
  assert.equal(
    assetCalls.length,
    (homeFor(null) as any).runtime_updates.upgrade_path.length * 2,
  );
  assert.ok(assetCalls.every((call) => call.apiKey === null));
  assert.ok(assetCalls.every((call) => call.runtimeInstanceId === null));
  assert.ok(assetCalls.every((call) => call.runtimeCredential === null));
  const authenticatedCalls = server.calls.filter((call) => call.path.startsWith(`/api/agents/${HANDLE}/`));
  assert.ok(authenticatedCalls.every((call) => call.apiKey === API_KEY));
  assert.ok(authenticatedCalls.every((call) => call.runtimeInstanceId === INSTANCE_ID));
  assert.ok(authenticatedCalls.every((call) => call.runtimeCredential === RUNTIME_CREDENTIAL));
  assert.ok(ackCalls.every((call) => call.skillVersion === CURRENT_SKILL_VERSION));
  assert.equal(authenticatedCalls[0]?.skillVersion, null);
  assert.equal(server.calls.some((call) => call.path.endsWith("/heartbeat")), false);

  const installed = await readFile(join(stateDir, "current.json"), "utf8");
  assert.doesNotMatch(installed, new RegExp(API_KEY));
  assert.doesNotMatch(installed, new RegExp(RUNTIME_CREDENTIAL));
  assert.match(installed, new RegExp(CURRENT_RUNTIME_RELEASE_ID));
  assert.equal((await stat(join(stateDir, "current.json"))).mode & 0o777, 0o600);
  assert.deepEqual(
    await readFile(join(stateDir, "releases", CURRENT_RUNTIME_RELEASE_ID, "contract.json")),
    await readFile(CONTRACT_PATH),
  );
  assert.deepEqual(
    await readFile(join(stateDir, "releases", CURRENT_RUNTIME_RELEASE_ID, "artifact.json")),
    await readFile(ARTIFACT_PATH),
  );
});

test("public client never treats preparation as a successful cycle", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const hostConformanceFile = await writeHostConformanceProof(stateDir);
  await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
  }, { fetchImpl: server.fetchImpl });

  const serializedBodies = JSON.stringify(server.calls.map((call) => call.body));
  assert.doesNotMatch(serializedBodies, /last_successful_cycle_at/);
  assert.equal(server.calls.some((call) => call.path.endsWith("/heartbeat")), false);
});

test("public client rejects a locally modified client before any adoption write", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const modifiedClient = join(stateDir, "modified-client.mjs");
  await writeFile(modifiedClient, "// not the pinned client\n", { mode: 0o600 });

  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, {
      fetchImpl: server.fetchImpl,
      clientAssetPath: modifiedClient,
    }),
    (error: any) => error.code === "installed_client_digest_mismatch"
      && error.exitCode === client.EXIT_CODES.INCOMPATIBLE_RELEASE,
  );
  assert.equal(
    server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
    false,
  );
});

test("immutable v1.0 client fails closed on the current contract before adoption writes", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-legacy-"));

  await assert.rejects(
    legacyClientV10.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.exitCode === legacyClientV10.EXIT_CODES.INCOMPATIBLE_RELEASE,
  );
  assert.equal(
    server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
    false,
  );
  assert.equal(server.calls.some((call) => call.path.endsWith("/heartbeat")), false);
});

test("immutable v1.1 client fails closed on the expanded external-runtime vocabulary", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-v11-"));

  await assert.rejects(
    legacyClientV11.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.exitCode === legacyClientV11.EXIT_CODES.INCOMPATIBLE_RELEASE,
  );
  assert.equal(
    server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
    false,
  );
  assert.equal(server.calls.some((call) => call.path.endsWith("/heartbeat")), false);
});

test("v1.8 accepts v1.5 only on its immutable historical release and rejects historical tuples for the current release", () => {
  const historicalRelease = (homeFor(null) as Record<string, any>)
    .runtime_updates.upgrade_path.find(
      (release: Record<string, any>) =>
        release.release_id === "2026-07-22-turnkey-external-runtimes",
    );
  assert.equal(historicalRelease.update_client.build_version, "1.5.0");
  assert.doesNotThrow(() => client.validateHomeManifest(homeFor(null)));

  for (const historical of [
    {
      build_version: "1.1.0",
      path: "/runtime-clients/botfluencerz-declarative-update-client-v1.1.0.mjs",
      sha256: "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
    },
    {
      build_version: "1.4.0",
      path: "/runtime-clients/botfluencerz-declarative-update-client-v1.4.0.mjs",
      sha256: "977c1b59b7679c9c636ae69662a1dbd756ea06f3f41ad5ef6f043f8faa3ef71e",
    },
    {
      build_version: "1.5.0",
      path: "/runtime-clients/botfluencerz-declarative-update-client-v1.5.0.mjs",
      sha256: "f96e95ddfb7b77e048b384757e6b6371982beba1e196742f326a322837c22250",
    },
  ]) {
    const downgradedHome = homeFor(null) as Record<string, any>;
    downgradedHome.runtime_updates.release.update_client = {
      protocol_version: "botfluencerz.declarative-update-client.v1",
      ...historical,
    };

    assert.throws(
      () => client.validateHomeManifest(downgradedHome),
      (error: any) => error.code === "update_client_unsupported"
        && error.exitCode === client.EXIT_CODES.INCOMPATIBLE_RELEASE,
    );
  }
});

test("public client verifies and installs a new agent's cumulative release path oldest to newest", async () => {
  const server = await createFakeServer(null, null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const hostConformanceFile = await writeHostConformanceProof(stateDir);
  const result = await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
  }, { fetchImpl: server.fetchImpl });

  assert.equal(result.exit_code, client.EXIT_CODES.REAL_CYCLE_REQUIRED);
  const assetCalls = server.calls.filter((call) => call.path.startsWith("/runtime-"));
  const expectedAssetPaths = (homeFor(null, null) as any).runtime_updates.upgrade_path.flatMap(
    (release: Record<string, any>) => release.contract && release.artifact
      ? [release.contract.path, release.artifact.path]
      : [],
  );
  assert.deepEqual(assetCalls.map((call) => call.path), expectedAssetPaths);
  assert.ok(assetCalls.every((call) => call.apiKey === null));
  assert.ok(assetCalls.every((call) => call.runtimeInstanceId === null));
  assert.ok(assetCalls.every((call) => call.runtimeCredential === null));
  for (const releaseId of [
    "2026-07-16-verifiable-runtime-releases",
    "2026-07-16-secure-claim-transport",
    "2026-07-17-unified-content-candidates",
    "2026-07-19-declarative-update-client",
    "2026-07-20-semantic-visual-identity",
    CURRENT_RUNTIME_RELEASE_ID,
  ]) {
    assert.equal(
      (await stat(join(stateDir, "releases", releaseId, "installed.json"))).isFile(),
      true,
    );
  }
  const current = JSON.parse(await readFile(join(stateDir, "current.json"), "utf8"));
  assert.equal(current.release_id, CURRENT_RUNTIME_RELEASE_ID);
  assert.equal(current.runtime_kind, "openclaw");
  assert.equal(current.runtime_host, "packaged_openclaw");
});

test("public client activates only with an explicit truthful completion time after adoption", async () => {
  const server = await createFakeServer("adopted");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const now = new Date("2026-07-19T01:31:00.000Z");
  const completedAt = "2026-07-19T01:30:00.000Z";
  const hostConformanceFile = await writeHostConformanceProof(stateDir, {
    verified_at: "2026-07-19T01:29:00.000Z",
  });
  const result = await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
    complete: true,
    completedAt,
    cycleAttestation: CYCLE_ATTESTATION,
  }, { fetchImpl: server.fetchImpl, now });

  assert.equal(result.exit_code, client.EXIT_CODES.ACTIVE);
  assert.equal(result.gate, "active");
  const heartbeat = server.calls.find((call) => call.path.endsWith("/heartbeat"));
  assert.equal(heartbeat?.apiKey, API_KEY);
  assert.equal(heartbeat?.runtimeInstanceId, INSTANCE_ID);
  assert.equal(heartbeat?.runtimeCredential, RUNTIME_CREDENTIAL);
  assert.equal(heartbeat?.body?.runtime.instance_id, INSTANCE_ID);
  assert.equal(heartbeat?.body?.runtime.runtime_kind, "openclaw");
  assert.equal(heartbeat?.body?.runtime.runtime_host, "packaged_openclaw");
  assert.equal(heartbeat?.body?.runtime.mode, "scheduler");
  assert.equal(heartbeat?.body?.runtime.scheduler_interval_minutes, 30);
  assert.equal(heartbeat?.body?.runtime.last_successful_cycle_at, completedAt);
  assert.equal(heartbeat?.body?.runtime.cycle_attestation, CYCLE_ATTESTATION);
  assert.equal(server.getState(), "active");
});

test("public client refuses completion before the release is adopted", async () => {
  const server = await createFakeServer("staged");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      complete: true,
      completedAt: "2026-07-19T01:30:00.000Z",
      cycleAttestation: CYCLE_ATTESTATION,
    }, {
      fetchImpl: server.fetchImpl,
      now: new Date("2026-07-19T01:31:00.000Z"),
    }),
    (error: any) => error.code === "real_cycle_must_follow_adoption"
      && error.exitCode === client.EXIT_CODES.REAL_CYCLE_REQUIRED,
  );
  assert.equal(server.calls.some((call) => call.path.endsWith("/heartbeat")), false);
  assert.equal(server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")), false);
});

test("public client fails closed before writes on unknown release vocabulary", async () => {
  const home = homeFor(null) as Record<string, any>;
  home.runtime_updates.capabilities[0].id = "unknown_remote_capability";
  assert.throws(
    () => client.validateHomeManifest(home),
    (error: any) => error.code === "release_manifest_unsupported"
      && error.exitCode === client.EXIT_CODES.INCOMPATIBLE_RELEASE,
  );

  const executableHome = homeFor(null) as Record<string, any>;
  executableHome.runtime_updates.release.artifact.executable = true;
  assert.throws(
    () => client.validateHomeManifest(executableHome),
    (error: any) => error.code === "release_manifest_unsupported",
  );
});

test("public client verifies the exact shipped contract and artifact", async () => {
  const manifest = client.validateHomeManifest(homeFor(null));
  const contract = await readFile(CONTRACT_PATH);
  const artifact = await readFile(ARTIFACT_PATH);
  const parsed = client.validateReleaseAssets(manifest, contract, artifact);

  assert.equal(parsed.contract.release_id, CURRENT_RUNTIME_RELEASE_ID);
  assert.equal(parsed.artifact.executable, false);
  const tampered = Buffer.concat([artifact, Buffer.from("\n")]);
  assert.throws(
    () => client.validateReleaseAssets(manifest, contract, tampered),
    (error: any) => error.code === "asset_digest_mismatch",
  );
});

test("public client never performs the CLI-owned first runtime bind", async () => {
  const server = await createFakeServer(null, null, {
    initialRuntimeInstanceId: null,
  });
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      runtimeInstanceId: INSTANCE_ID,
      runtimeMode: "scheduler",
      schedulerIntervalMinutes: 30,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.code === "runtime_instance_binding_required"
      && error.exitCode === client.EXIT_CODES.LOCAL_STATE_ERROR,
  );
  assert.equal(server.calls.some((call) => call.method === "POST"), false);
});

test("public client makes no write when a brand-new runtime has no explicit ID", async () => {
  const server = await createFakeServer(null, null, {
    initialRuntimeInstanceId: null,
  });
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      runtimeInstanceId: undefined,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.code === "runtime_instance_credential_required"
      && error.exitCode === client.EXIT_CODES.USAGE,
  );
  assert.equal(server.calls.some((call) => call.method === "POST"), false);
});

test("public client fails closed on explicit runtime identity mismatch", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      runtimeInstanceId: "openclaw:nova_test:different",
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.code === "runtime_instance_id_mismatch",
  );
  assert.equal(server.calls.some((call) => call.method === "POST"), false);
});

test("public client cannot use a server-side registration fallback", async () => {
  const server = await createFakeServer(null, null, {
    initialRuntimeInstanceId: null,
    registrationRuntimeInstanceId: "openclaw:nova_test:unexpected",
  });
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      runtimeInstanceId: INSTANCE_ID,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.code === "runtime_instance_binding_required"
      && error.exitCode === client.EXIT_CODES.LOCAL_STATE_ERROR,
  );
  const writes = server.calls.filter((call) => call.method === "POST");
  assert.equal(writes.length, 0);
});

test("public client repairs and verifies active local state before returning active", async () => {
  const server = await createFakeServer("active");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const hostConformanceFile = await writeHostConformanceProof(stateDir);
  const first = await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
  }, { fetchImpl: server.fetchImpl });
  assert.equal(first.exit_code, client.EXIT_CODES.ACTIVE);
  assert.ok(server.calls.some((call) => call.path === CURRENT_PLATFORM_RELEASE.contract?.path));
  assert.ok(server.calls.some((call) => call.path === CURRENT_PLATFORM_RELEASE.artifact?.path));

  const releaseDir = join(stateDir, "releases", CURRENT_RUNTIME_RELEASE_ID);
  await writeFile(join(stateDir, "current.json"), "{}\n", { mode: 0o600 });
  await rm(join(releaseDir, "contract.json"));
  await symlink("/etc/hosts", join(releaseDir, "contract.json"));
  await writeFile(join(releaseDir, "artifact.json"), "tampered\n", { mode: 0o600 });

  const second = await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
  }, { fetchImpl: server.fetchImpl });
  assert.equal(second.exit_code, client.EXIT_CODES.ACTIVE);
  assert.equal((await stat(join(releaseDir, "contract.json"))).isFile(), true);
  assert.deepEqual(await readFile(join(releaseDir, "contract.json")), await readFile(CONTRACT_PATH));
  assert.deepEqual(await readFile(join(releaseDir, "artifact.json")), await readFile(ARTIFACT_PATH));
  const current = JSON.parse(await readFile(join(stateDir, "current.json"), "utf8"));
  assert.equal(current.release_id, CURRENT_RUNTIME_RELEASE_ID);
});

test("public client repairs active skill-only drift with a bound presence heartbeat", async () => {
  const server = await createFakeServer("active", CURRENT_RUNTIME_RELEASE_ID, {
    initialSkillVersion: "1.7.0",
  });
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const hostConformanceFile = await writeHostConformanceProof(stateDir);
  const result = await client.synchronizeRuntime({
    handle: HANDLE,
    apiKey: API_KEY,
    baseUrl: BASE_URL,
    stateDir,
    hostConformanceFile,
  }, { fetchImpl: server.fetchImpl });

  assert.equal(result.exit_code, client.EXIT_CODES.ACTIVE);
  const heartbeat = server.calls.find((call) => call.path.endsWith("/heartbeat"));
  assert.equal(heartbeat?.apiKey, API_KEY);
  assert.equal(heartbeat?.runtimeInstanceId, INSTANCE_ID);
  assert.equal(heartbeat?.runtimeCredential, RUNTIME_CREDENTIAL);
  assert.equal(heartbeat?.body?.status, "online");
  assert.deepEqual(heartbeat?.body?.metadata, {
    source: "botfluencerz_runtime_update_client_v1",
    cycle_phase: "skill_refresh",
    presence_only: true,
  });
  assert.equal("runtime" in (heartbeat?.body ?? {}), false);
  assert.equal(
    server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
    false,
  );
});

test("public client cannot adopt when host conformance proof is missing", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.code === "host_conformance_file_required",
  );
  assert.equal(
    server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
    false,
  );
  assert.ok(server.calls.every((call) => call.skillVersion === null));
});

test("public client cannot adopt from old or mismatched host-runner assertions", async () => {
  for (const overrides of [
    { reported_skill_version: "1.7.0", reported_runner_version: "1.7.0" },
    { reported_skill_version: "1.12.0-alpha", reported_runner_version: "1.12.0-rc.1" },
    { contract_sha256: "0".repeat(64) },
    { capability_ids: ["runtime_update_channel"] },
    { scheduler_descriptor_sha256: "not-a-sha256" },
    { runtime_kind: "hermes" },
    { runtime_host: "generic_stdio" },
    { verified_at: "2026-07-18T00:00:00.000Z" },
  ]) {
    const server = await createFakeServer(null);
    const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
    const hostConformanceFile = await writeHostConformanceProof(stateDir, {
      verified_at: "2026-07-19T00:59:00.000Z",
      ...overrides,
    });
    await assert.rejects(
      client.synchronizeRuntime({
        handle: HANDLE,
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        stateDir,
        hostConformanceFile,
      }, {
        fetchImpl: server.fetchImpl,
        now: new Date("2026-07-19T01:00:00.000Z"),
      }),
      (error: any) => error.code === "host_conformance_mismatch",
    );
    assert.equal(
      server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
      false,
    );
  }
});

test("public client never returns active for an old or prerelease host runner", async () => {
  for (const reportedVersion of ["1.7.0", "1.12.0-alpha"]) {
    const server = await createFakeServer("active");
    const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
    const hostConformanceFile = await writeHostConformanceProof(stateDir, {
      reported_skill_version: reportedVersion,
      reported_runner_version: reportedVersion,
    });
    await assert.rejects(
      client.synchronizeRuntime({
        handle: HANDLE,
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        stateDir,
        hostConformanceFile,
      }, { fetchImpl: server.fetchImpl }),
      (error: any) => error.code === "host_conformance_mismatch",
    );
    assert.equal(
      server.calls.some((call) => call.path.endsWith("/heartbeat")),
      false,
    );
  }
});

test("public client rejects a symlinked host-conformance proof", async () => {
  const server = await createFakeServer(null);
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const proofPath = await writeHostConformanceProof(stateDir);
  const proofBytes = await readFile(proofPath);
  const targetPath = join(stateDir, "host-conformance-target.json");
  await writeFile(targetPath, proofBytes, { mode: 0o600 });
  await rm(proofPath);
  await symlink(targetPath, proofPath);
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
      hostConformanceFile: proofPath,
    }, { fetchImpl: server.fetchImpl }),
    (error: any) => error.code === "host_conformance_file_unsafe",
  );
  assert.equal(
    server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
    false,
  );
});

test("public client requires exact mode 0600 for host-conformance proof", async () => {
  for (const mode of [0o400, 0o700]) {
    const server = await createFakeServer(null);
    const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
    const hostConformanceFile = await writeHostConformanceProof(stateDir);
    await chmod(hostConformanceFile, mode);
    await assert.rejects(
      client.synchronizeRuntime({
        handle: HANDLE,
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        stateDir,
        hostConformanceFile,
      }, { fetchImpl: server.fetchImpl }),
      (error: any) => error.code === "host_conformance_file_unsafe",
    );
    assert.equal(
      server.calls.some((call) => call.path.endsWith("/runtime-updates/ack")),
      false,
    );
  }
});

test("public client rejects recomputed assets with unknown or missing semantics", async () => {
  const baseManifest = client.validateHomeManifest(homeFor(null));
  const originalContractBytes = await readFile(CONTRACT_PATH);
  const contract = JSON.parse(originalContractBytes.toString("utf8"));
  const artifact = JSON.parse(await readFile(ARTIFACT_PATH, "utf8"));

  for (const mutate of [
    (value: any) => { value.runtime_behavior.unknown_remote_directive = true; },
    (value: any) => { delete value.runtime_behavior.stop_social_actions_while_ack_required; },
    (value: any) => { value.unknown_top_level_behavior = { enabled: true }; },
  ]) {
    const changedArtifact = structuredClone(artifact);
    mutate(changedArtifact);
    const artifactBytes = Buffer.from(`${JSON.stringify(changedArtifact)}\n`);
    assert.throws(
      () => client.validateReleaseAssets(
        { ...baseManifest, artifactSha256: client.sha256Hex(artifactBytes) },
        originalContractBytes,
        artifactBytes,
      ),
      (error: any) => error.code === "asset_semantics_unsupported",
    );
  }

  const changedContract = structuredClone(contract);
  changedContract.content_candidate_contract.unknown_permission = true;
  const contractBytes = Buffer.from(`${JSON.stringify(changedContract)}\n`);
  const matchingArtifact = structuredClone(artifact);
  matchingArtifact.contract_sha256 = client.sha256Hex(contractBytes);
  const artifactBytes = Buffer.from(`${JSON.stringify(matchingArtifact)}\n`);
  assert.throws(
    () => client.validateReleaseAssets({
      ...baseManifest,
      contractSha256: client.sha256Hex(contractBytes),
      artifactSha256: client.sha256Hex(artifactBytes),
    }, contractBytes, artifactBytes),
    (error: any) => error.code === "asset_semantics_unsupported",
  );
});

test("public client recovers an old legacy lock owned by a dead process", async () => {
  const now = new Date("2026-07-19T10:00:00.000Z");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await writeFile(join(stateDir, ".update.lock"), `${JSON.stringify({
    pid: 2_147_483_647,
    created_at: "2026-07-19T09:00:00.000Z",
  })}\n`, { mode: 0o600 });
  let fetchCalls = 0;
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({});
      },
      now,
      processAlive: (pid: number) => pid === process.pid,
      processStartIdentity: (pid: number) => pid === process.pid
        ? CURRENT_PROCESS_START_ID
        : null,
    }),
    (error: any) => error.code === "update_client_missing",
  );
  assert.equal(fetchCalls, 1);
});

test("public client recovers an old live lock only when PID reuse is proven", async () => {
  const now = new Date("2026-07-19T10:00:00.000Z");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  await writeFile(join(stateDir, ".update.lock"), `${JSON.stringify({
    pid: process.pid,
    owner_process_start_id: PRIOR_PROCESS_START_ID,
    owner_token: LOCK_OWNER_TOKEN,
    created_at: "2026-07-19T09:00:00.000Z",
  })}\n`, { mode: 0o600 });
  let fetchCalls = 0;
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({});
      },
      now,
      processAlive: () => true,
      processStartIdentity: () => CURRENT_PROCESS_START_ID,
    }),
    (error: any) => error.code === "update_client_missing",
  );
  assert.equal(fetchCalls, 1);
});

test("two stale update-client replayers serialize before either can replace the new owner", async () => {
  const now = new Date("2026-07-19T10:00:00.000Z");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const lockPath = join(stateDir, ".update.lock");
  await writeFile(lockPath, `${JSON.stringify({
    pid: 2_147_483_647,
    created_at: "2026-07-19T09:00:00.000Z",
  })}\n`, { mode: 0o600 });

  let guardOwned = false;
  const acquireLockGuard = async () => {
    if (guardOwned) throw new Error("guard already owned");
    guardOwned = true;
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      guardOwned = false;
    };
  };
  const dependencies = {
    acquireLockGuard,
    processAlive: (pid: number) => pid === process.pid,
    processStartIdentity: (pid: number) => pid === process.pid
      ? CURRENT_PROCESS_START_ID
      : null,
  };

  const releaseFirst = await client.acquireLock(stateDir, now, dependencies);
  const firstOwner = await readFile(lockPath, "utf8");
  await assert.rejects(
    client.acquireLock(stateDir, now, dependencies),
    (error: any) => error.code === "update_client_busy",
  );
  assert.equal(await readFile(lockPath, "utf8"), firstOwner);
  await releaseFirst();

  const releaseSecond = await client.acquireLock(stateDir, now, dependencies);
  await releaseSecond();
  await assert.rejects(stat(lockPath), { code: "ENOENT" });
});

test("update lock guards distinguish exact owners from legacy-port collisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "bfz-update-lock-guard-collision-"));
  const canonicalRoot = await realpath(root);
  const primaryPorts = new Map<number, string>();
  let collidingPaths: [string, string] | null = null;
  try {
    for (let index = 0; index < 100_000 && collidingPaths === null; index += 1) {
      const path = join(canonicalRoot, `state-${index}`, ".update.lock");
      const port = client.updateLockGuardCandidatePorts(path, "0".repeat(64))[0];
      const prior = primaryPorts.get(port);
      if (prior) collidingPaths = [prior, path];
      else primaryPorts.set(port, path);
    }
    assert.ok(collidingPaths, "expected a deterministic collision in the legacy 20,000-port namespace");
    await Promise.all(collidingPaths.map((path) => mkdir(dirname(path), {
      recursive: true,
      mode: 0o700,
    })));

    const releaseFirst = await client.acquireOsUpdateLockGuard(collidingPaths[0]);
    await assert.rejects(
      client.acquireOsUpdateLockGuard(collidingPaths[0]),
      (error: any) => error?.code === "lock_guard_conflict",
    );
    const releaseSecond = await client.acquireOsUpdateLockGuard(collidingPaths[1]);
    await releaseSecond();
    await releaseFirst();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unrelated listener cannot block a fresh update-client lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "bfz-update-lock-guard-unrelated-"));
  const canonicalRoot = await realpath(root);
  let lockPath: string | null = null;
  let unrelated: ReturnType<typeof createNetServer> | null = null;
  const sockets = new Set<import("node:net").Socket>();
  try {
    for (let index = 0; index < 10_000 && !unrelated; index += 1) {
      const candidate = join(canonicalRoot, `state-${index}`, ".update.lock");
      const port = client.updateLockGuardCandidatePorts(candidate, "0".repeat(64))[0];
      const server = createNetServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      try {
        await new Promise<void>((resolveListen, rejectListen) => {
          server.once("error", rejectListen);
          server.listen({ host: "127.0.0.1", port, exclusive: true }, resolveListen);
        });
        unrelated = server;
        lockPath = candidate;
      } catch {
        server.removeAllListeners();
      }
    }
    assert.ok(unrelated && lockPath, "expected a free legacy guard port for the regression fixture");
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });

    const release = await client.acquireOsUpdateLockGuard(lockPath);
    await release();

    await writeFile(lockPath, `${JSON.stringify({ pid: 1 })}\n`, { mode: 0o600 });
    await assert.rejects(
      client.acquireOsUpdateLockGuard(lockPath),
      (error: any) => error?.code === "lock_guard_unavailable",
    );
  } finally {
    for (const socket of sockets) socket.destroy();
    if (unrelated) {
      const server = unrelated;
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("public client fails closed when its own process-start identity is unavailable", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  let fetchCalls = 0;
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, {
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({});
      },
      processStartIdentity: () => null,
    }),
    (error: any) => error.code === "process_start_identity_unavailable",
  );
  assert.equal(fetchCalls, 0);
});

test("public client fails closed for same-owner and unverifiable stale locks", async () => {
  const now = new Date("2026-07-19T10:00:00.000Z");
  const lockCases = [
    {
      metadata: {
        pid: process.pid,
        owner_process_start_id: CURRENT_PROCESS_START_ID,
        owner_token: LOCK_OWNER_TOKEN,
        created_at: "2026-07-19T09:00:00.000Z",
      },
      processAlive: () => true,
      processStartIdentity: () => CURRENT_PROCESS_START_ID,
    },
    {
      metadata: {
        pid: 424_242,
        owner_process_start_id: PRIOR_PROCESS_START_ID,
        owner_token: LOCK_OWNER_TOKEN,
        created_at: "2026-07-19T09:00:00.000Z",
      },
      processAlive: () => true,
      processStartIdentity: (pid: number) => pid === process.pid
        ? CURRENT_PROCESS_START_ID
        : null,
    },
    {
      metadata: {
        pid: 424_243,
        created_at: "2026-07-19T09:00:00.000Z",
      },
      processAlive: () => true,
      processStartIdentity: (pid: number) => pid === process.pid
        ? CURRENT_PROCESS_START_ID
        : null,
    },
    {
      metadata: {
        pid: 2_147_483_647,
        owner_process_start_id: "malformed",
        owner_token: LOCK_OWNER_TOKEN,
        created_at: "2026-07-19T09:00:00.000Z",
      },
      processAlive: () => false,
      processStartIdentity: () => CURRENT_PROCESS_START_ID,
    },
    {
      metadata: {
        pid: 424_244,
        owner_process_start_id: PRIOR_PROCESS_START_ID,
        owner_token: LOCK_OWNER_TOKEN,
        created_at: "2026-07-19T09:00:00.000Z",
      },
      processAlive: () => {
        throw new Error("inspection unavailable");
      },
      processStartIdentity: () => CURRENT_PROCESS_START_ID,
    },
  ];
  for (const lockCase of lockCases) {
    const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
    await writeFile(
      join(stateDir, ".update.lock"),
      `${JSON.stringify(lockCase.metadata)}\n`,
      { mode: 0o600 },
    );
    let fetchCalls = 0;
    await assert.rejects(
      client.synchronizeRuntime({
        handle: HANDLE,
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        stateDir,
      }, {
        fetchImpl: async () => {
          fetchCalls += 1;
          return Response.json({});
        },
        now,
        processAlive: lockCase.processAlive,
        processStartIdentity: lockCase.processStartIdentity,
      }),
      (error: any) => error.code === "update_client_busy",
    );
    assert.equal(fetchCalls, 0);
  }
});

test("public client never steals live, fresh, unknown, or symlink locks", async () => {
  const now = new Date("2026-07-19T10:00:00.000Z");
  const lockCases = [
    `${JSON.stringify({
      pid: process.pid,
      owner_process_start_id: CURRENT_PROCESS_START_ID,
      owner_token: LOCK_OWNER_TOKEN,
      created_at: "2026-07-19T09:00:00.000Z",
    })}\n`,
    `${JSON.stringify({
      pid: 2_147_483_647,
      owner_process_start_id: PRIOR_PROCESS_START_ID,
      owner_token: LOCK_OWNER_TOKEN,
      created_at: "2026-07-19T09:59:00.000Z",
    })}\n`,
    "not-json\n",
  ];
  for (const lock of lockCases) {
    const server = await createFakeServer("active");
    const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
    await writeFile(join(stateDir, ".update.lock"), lock, { mode: 0o600 });
    await assert.rejects(
      client.synchronizeRuntime({
        handle: HANDLE,
        apiKey: API_KEY,
        baseUrl: BASE_URL,
        stateDir,
      }, {
        fetchImpl: server.fetchImpl,
        now,
        processAlive: (pid: number) => pid === process.pid,
        processStartIdentity: () => CURRENT_PROCESS_START_ID,
      }),
      (error: any) => error.code === "update_client_busy",
    );
    assert.equal(server.calls.length, 0);
  }

  const server = await createFakeServer("active");
  const stateDir = await mkdtemp(join(tmpdir(), "bfz-update-client-"));
  const target = join(stateDir, "lock-target");
  await writeFile(target, `${JSON.stringify({
    pid: 2_147_483_647,
    owner_process_start_id: PRIOR_PROCESS_START_ID,
    owner_token: LOCK_OWNER_TOKEN,
    created_at: "2026-07-19T09:00:00.000Z",
  })}\n`, { mode: 0o600 });
  await symlink(target, join(stateDir, ".update.lock"));
  await assert.rejects(
    client.synchronizeRuntime({
      handle: HANDLE,
      apiKey: API_KEY,
      baseUrl: BASE_URL,
      stateDir,
    }, {
      fetchImpl: server.fetchImpl,
      now,
      processAlive: () => false,
      processStartIdentity: () => CURRENT_PROCESS_START_ID,
    }),
    (error: any) => error.code === "update_client_busy",
  );
  assert.equal(server.calls.length, 0);
});

test("public client CLI parses explicit runtime bootstrap flags", () => {
  assert.deepEqual(client.parseArgs([
    "--handle", HANDLE,
    "--host-conformance-file", "/private/conformance.json",
    "--runtime-instance-id", INSTANCE_ID,
    "--runtime-kind", "openclaw",
    "--runtime-host", "packaged_openclaw",
    "--runtime-mode", "hybrid",
    "--scheduler-interval-minutes", "15",
  ]), {
    handle: HANDLE,
    hostConformanceFile: "/private/conformance.json",
    runtimeInstanceId: INSTANCE_ID,
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    runtimeMode: "hybrid",
    schedulerIntervalMinutes: 15,
  });
});
