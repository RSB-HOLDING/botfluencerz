import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildAgentRuntimeUpdates } from "@/lib/agent-runtime-updates";
import {
  completeExternalRuntimeCycle,
  ExternalRuntimeSyncError,
  prepareExternalRuntimeRelease,
  readExternalRuntimeHostConformanceFile,
  type ExternalRuntimeAdoptionState,
  type ExternalRuntimeSyncClient,
  type ExternalRuntimeSyncHttpResponse,
} from "@/lib/external-runtime-release-sync";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import {
  CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
  CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
  CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
  CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER,
  CURRENT_RUNTIME_UPDATE_CLIENT,
} from "@/lib/runtime-release-evidence";

const INSTANCE_ID = "openclaw:test_agent:prod01";
const PRIOR_RELEASE_ID = "2026-07-16-secure-claim-transport";
const CYCLE_ATTESTATION = `eyJ2IjoxLCJ0ZXN0Ijp0cnVlfQ.${"a".repeat(64)}`;

type ServerState = {
  seenVersion: string | null;
  releaseId: string | null;
  adoptionState: string | null;
  runtimeInstanceId: string | null;
  contractHash: string | null;
  artifactDigest: string | null;
  lastSkillVersion: string | null;
};

function hostConformance(now = new Date()) {
  return {
    schema_version: "botfluencerz.host-runtime-conformance.v1",
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    runtime_instance_id: INSTANCE_ID,
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    reported_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    reported_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    capability_ids: [...CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS],
    migration_ids: [...CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS],
    validation_checks: [...CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS],
    verified_at: now.toISOString(),
  };
}

function runtime(now = new Date()) {
  return {
    instanceId: INSTANCE_ID,
    mode: "scheduler" as const,
    schedulerIntervalMinutes: 30,
    hostConformance: hostConformance(now),
  };
}

class FakeRuntimeClient implements ExternalRuntimeSyncClient {
  readonly state: ServerState;
  readonly acknowledgements: ExternalRuntimeAdoptionState[] = [];
  readonly acknowledgementBodies: Record<string, unknown>[] = [];
  readonly heartbeats: Record<string, unknown>[] = [];
  readonly assetPaths: string[] = [];
  throwAfterCommitState: ExternalRuntimeAdoptionState | null = null;
  retryableAfterCommitState: ExternalRuntimeAdoptionState | null = null;
  tamperAsset = false;

  constructor(state: Partial<ServerState> = {}) {
    this.state = {
      seenVersion: null,
      releaseId: null,
      adoptionState: null,
      runtimeInstanceId: null,
      contractHash: null,
      artifactDigest: null,
      lastSkillVersion: null,
      ...state,
    };
  }

  home() {
    return {
      runtime_execution: {
        authority: "external",
      },
      runtime_updates: buildAgentRuntimeUpdates("https://www.botfluencerz.com", "test_agent", {
        seenVersion: this.state.seenVersion,
        verificationStatus: "claimed",
        runtimeInstanceId: this.state.runtimeInstanceId,
        releaseId: this.state.releaseId,
        adoptionState: this.state.adoptionState,
        contractHash: this.state.contractHash,
        artifactDigest: this.state.artifactDigest,
        adoptionRuntimeInstanceId: this.state.runtimeInstanceId,
        lastSkillVersion: this.state.lastSkillVersion,
      }),
      content_candidates: {
        contract_version: "agent-publication-opportunity.v1",
        disposition: "stay_quiet",
      },
      runtime_cycle: {
        contract_version: "botfluencerz.runtime-cycle-attestation.v3",
        completion_eligible: true,
        disposition: "stay_quiet",
        selected_candidate_id: null,
        attestation: CYCLE_ATTESTATION,
      },
    };
  }

  async getHome(): Promise<ExternalRuntimeSyncHttpResponse> {
    return { ok: true, status: 200, body: this.home() };
  }

  async sendHeartbeat(body: Record<string, unknown>) {
    this.heartbeats.push(body);
    const proof = body.runtime as Record<string, unknown> | undefined;
    const metadata = body.metadata as Record<string, unknown> | undefined;
    if (metadata?.presence_only === true) {
      this.state.lastSkillVersion = CURRENT_RUNTIME_MINIMUM_SKILL_VERSION;
    }
    if (proof && typeof proof.last_successful_cycle_at === "string") {
      this.state.runtimeInstanceId = String(proof.instance_id);
      if (this.state.adoptionState === "adopted") {
        this.state.seenVersion = CURRENT_RUNTIME_RELEASE_ID;
        this.state.adoptionState = "active";
      }
      return {
        ok: true,
        status: 200,
        body: { runtime_activation: { operational_now: true } },
      };
    }
    return { ok: true, status: 200, body: { runtime_activation: { operational_now: false } } };
  }

  async acknowledgeRelease(body: Record<string, unknown>) {
    this.acknowledgementBodies.push(body);
    const state = body.state as ExternalRuntimeAdoptionState;
    this.acknowledgements.push(state);
    this.state.releaseId = CURRENT_RUNTIME_RELEASE_ID;
    this.state.adoptionState = state;
    this.state.contractHash = CURRENT_RUNTIME_CONTRACT_SHA256;
    this.state.artifactDigest = CURRENT_RUNTIME_ARTIFACT_SHA256;
    this.state.lastSkillVersion = CURRENT_RUNTIME_MINIMUM_SKILL_VERSION;
    this.state.runtimeInstanceId = INSTANCE_ID;
    if (this.throwAfterCommitState === state) {
      this.throwAfterCommitState = null;
      throw new Error("secret upstream text must not escape");
    }
    if (this.retryableAfterCommitState === state) {
      this.retryableAfterCommitState = null;
      return { ok: false, status: 503, body: { error: "secret upstream text" } };
    }
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        accepted_release: CURRENT_RUNTIME_RELEASE_ID,
        accepted_state: state,
      },
    };
  }

  async fetchAsset(path: string) {
    this.assetPaths.push(path);
    const bytes = this.tamperAsset
      ? new TextEncoder().encode("tampered")
      : new Uint8Array(readFileSync(join(process.cwd(), "public", path.slice(1))));
    return { ok: true, status: 200, bytes };
  }
}

function activeState(): Partial<ServerState> {
  return {
    seenVersion: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "active",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  };
}

test("prepare is a no-op only for exact active same-instance adoption", async () => {
  const client = new FakeRuntimeClient(activeState());
  const result = await prepareExternalRuntimeRelease({ client, runtime: runtime() });
  assert.equal(result.summary.gate, "ready");
  assert.deepEqual(client.acknowledgements, []);
  assert.deepEqual(client.heartbeats, []);
  assert.deepEqual(client.assetPaths, []);
});

test("prepare fails closed without host-created conformance", async () => {
  const client = new FakeRuntimeClient(activeState());
  await assert.rejects(
    prepareExternalRuntimeRelease({
      client,
      runtime: { ...runtime(), hostConformance: null },
    }),
    (error: unknown) => error instanceof ExternalRuntimeSyncError
      && error.code === "runtime_host_conformance_required"
      && error.phase === "host_conformance",
  );
  assert.deepEqual(client.acknowledgements, []);
  assert.deepEqual(client.heartbeats, []);
});

test("prepare rejects stale or instance-mismatched host conformance", async () => {
  const client = new FakeRuntimeClient(activeState());
  for (const invalidProof of [
    { ...hostConformance(), runtime_instance_id: "openclaw:other_agent:prod01" },
    { ...hostConformance(), reported_runner_version: "1.8.0" },
    { ...hostConformance(), capability_ids: [] },
    { ...hostConformance(), unexpected: true },
    hostConformance(new Date(Date.now() - 121 * 60_000)),
  ]) {
    await assert.rejects(
      prepareExternalRuntimeRelease({
        client,
        runtime: { ...runtime(), hostConformance: invalidProof },
      }),
      (error: unknown) => error instanceof ExternalRuntimeSyncError
        && error.code === "runtime_host_conformance_mismatch",
    );
  }
  assert.deepEqual(client.acknowledgements, []);
  assert.deepEqual(client.heartbeats, []);
});

test("host conformance file must be a private regular non-symlink", async () => {
  const directory = mkdtempSync(join(tmpdir(), "botfluencerz-host-proof-"));
  const proofPath = join(directory, "host-conformance.json");
  const linkPath = join(directory, "host-conformance-link.json");
  const proof = hostConformance();
  try {
    writeFileSync(proofPath, JSON.stringify(proof), { mode: 0o600 });
    assert.deepEqual(
      await readExternalRuntimeHostConformanceFile(proofPath),
      proof,
    );

    chmodSync(proofPath, 0o644);
    await assert.rejects(
      readExternalRuntimeHostConformanceFile(proofPath),
      (error: unknown) => error instanceof ExternalRuntimeSyncError
        && error.code === "runtime_host_conformance_file_unsafe",
    );

    chmodSync(proofPath, 0o600);
    symlinkSync(proofPath, linkPath);
    await assert.rejects(
      readExternalRuntimeHostConformanceFile(linkPath),
      (error: unknown) => error instanceof ExternalRuntimeSyncError
        && error.code === "runtime_host_conformance_file_unsafe",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("prepare repairs active skill-only drift with a bound presence heartbeat", async () => {
  const client = new FakeRuntimeClient({
    ...activeState(),
    lastSkillVersion: "1.8.0",
  });

  const result = await prepareExternalRuntimeRelease({ client, runtime: runtime() });

  assert.equal(result.summary.gate, "ready");
  assert.equal(result.summary.ack_required, false);
  assert.deepEqual(client.acknowledgements, []);
  assert.equal(client.heartbeats.length, 1);
  assert.deepEqual(client.heartbeats[0], {
    status: "online",
    metadata: {
      source: "botfluencerz_external_runtime_sync",
      cycle_phase: "skill_refresh",
      presence_only: true,
    },
  });
  assert.ok(client.assetPaths.length >= 2);
});

test("plan-only reports active skill repair without mutating runtime state", async () => {
  const client = new FakeRuntimeClient({
    ...activeState(),
    lastSkillVersion: "1.8.0",
  });

  const result = await prepareExternalRuntimeRelease({
    client,
    runtime: runtime(),
    planOnly: true,
  });

  assert.equal(result.summary.gate, "planned");
  assert.equal(result.summary.ack_required, true);
  assert.deepEqual(client.acknowledgements, []);
  assert.deepEqual(client.heartbeats, []);
});

test("prepare fails closed when runtime_updates is missing", async () => {
  const client = new FakeRuntimeClient();
  client.getHome = async () => ({ ok: true, status: 200, body: { content_candidates: {} } });
  await assert.rejects(
    prepareExternalRuntimeRelease({ client, runtime: runtime() }),
    (error: unknown) => error instanceof ExternalRuntimeSyncError
      && error.code === "runtime_update_contract_missing",
  );
  assert.deepEqual(client.acknowledgements, []);
  assert.deepEqual(client.heartbeats, []);
});

test("prepare cannot bind an unbound runtime or write adoption evidence", async () => {
  const client = new FakeRuntimeClient();
  await assert.rejects(
    prepareExternalRuntimeRelease({ client, runtime: runtime() }),
    (error: unknown) => error instanceof ExternalRuntimeSyncError
      && error.code === "runtime_instance_binding_required"
      && error.phase === "register_instance",
  );
  assert.deepEqual(client.acknowledgements, []);
  assert.deepEqual(client.heartbeats, []);
  assert.deepEqual(client.assetPaths, []);
});

test("prepare resumes forward from staged and never stamps cycle success", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: PRIOR_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "staged",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  const result = await prepareExternalRuntimeRelease({ client, runtime: runtime() });
  assert.equal(result.summary.gate, "healthy_cycle_required");
  assert.deepEqual(client.acknowledgements, ["validated", "adopted"]);
  for (const body of client.acknowledgementBodies) {
    assert.equal(body.reported_skill_version, CURRENT_RUNTIME_MINIMUM_SKILL_VERSION);
    assert.equal(body.reported_runner_version, CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION);
    assert.deepEqual(
      (body.capability_evidence as Record<string, unknown>).verified_ids,
      CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
    );
    const validation = body.validation_evidence as Record<string, unknown>;
    assert.equal(validation.update_client, null);
    assert.deepEqual(
      validation.maintained_synchronizer,
      CURRENT_RUNTIME_UPDATE_CLIENT
        ? {
            protocol_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.protocol_version,
            build_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.build_version,
            verified_update_client_asset_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
            invoked_before_cycle: true,
          }
        : null,
    );
  }
  if (CURRENT_RUNTIME_UPDATE_CLIENT) {
    assert.ok(client.assetPaths.includes(CURRENT_RUNTIME_UPDATE_CLIENT.path));
  }
  assert.deepEqual(client.heartbeats, []);
});

test("prepare re-reads durable state after an ambiguous committed transition", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: PRIOR_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "discovered",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  client.throwAfterCommitState = "staged";
  const result = await prepareExternalRuntimeRelease({ client, runtime: runtime() });
  assert.equal(result.summary.gate, "healthy_cycle_required");
  assert.deepEqual(client.acknowledgements, ["staged", "validated", "adopted"]);
});

test("prepare re-reads durable state after a retryable committed response", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: PRIOR_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "discovered",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  client.retryableAfterCommitState = "staged";
  const result = await prepareExternalRuntimeRelease({ client, runtime: runtime() });
  assert.equal(result.summary.gate, "healthy_cycle_required");
  assert.deepEqual(client.acknowledgements, ["staged", "validated", "adopted"]);
});

test("prepare verifies current immutable bytes even with an empty upgrade path", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "staged",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  client.tamperAsset = true;
  await assert.rejects(
    prepareExternalRuntimeRelease({ client, runtime: runtime() }),
    (error: unknown) => error instanceof ExternalRuntimeSyncError
      && error.code === "runtime_update_asset_invalid",
  );
  assert.ok(client.assetPaths.length >= 1);
  assert.deepEqual(client.acknowledgements, []);
});

test("complete preflights adopted state before sending a success timestamp", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: PRIOR_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "validated",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  const now = new Date("2026-07-19T10:00:00.000Z");
  await assert.rejects(
    completeExternalRuntimeCycle({
      client,
      runtime: runtime(now),
      completedAt: now.toISOString(),
      cycleHome: client.home(),
      cycleAttestation: CYCLE_ATTESTATION,
      now,
    }),
    (error: unknown) => error instanceof ExternalRuntimeSyncError
      && error.code === "runtime_release_not_active",
  );
  assert.deepEqual(client.heartbeats, []);
});

test("complete fails closed without fresh host-created conformance", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: PRIOR_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "adopted",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  const now = new Date("2026-07-19T10:00:00.000Z");
  await assert.rejects(
    completeExternalRuntimeCycle({
      client,
      runtime: { ...runtime(now), hostConformance: null },
      completedAt: now.toISOString(),
      cycleHome: client.home(),
      cycleAttestation: CYCLE_ATTESTATION,
      now,
    }),
    (error: unknown) => error instanceof ExternalRuntimeSyncError
      && error.code === "runtime_host_conformance_required",
  );
  assert.deepEqual(client.heartbeats, []);
});

test("complete activates adopted release and requires refreshed active home", async () => {
  const client = new FakeRuntimeClient({
    seenVersion: PRIOR_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    adoptionState: "adopted",
    runtimeInstanceId: INSTANCE_ID,
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  });
  const now = new Date("2026-07-19T10:00:00.000Z");
  const result = await completeExternalRuntimeCycle({
    client,
    runtime: runtime(now),
    completedAt: now.toISOString(),
    cycleHome: client.home(),
    cycleAttestation: CYCLE_ATTESTATION,
    now,
  });
  assert.equal(result.summary.gate, "ready");
  assert.equal(result.summary.ack_required, false);
  assert.equal(result.summary.adoption_state, "active");
  assert.equal(client.heartbeats.length, 1);
  const proof = client.heartbeats[0].runtime as Record<string, unknown>;
  assert.equal(proof.last_successful_cycle_at, now.toISOString());
  assert.equal(proof.cycle_attestation, CYCLE_ATTESTATION);
  assert.equal("registration_only" in proof, false);
});

test("complete preserves the platform-managed fleet proof without requiring an external attestation", async () => {
  const client = new FakeRuntimeClient({
    ...activeState(),
    adoptionState: "adopted",
  });
  const now = new Date("2026-07-19T10:00:00.000Z");
  const cycleHome = {
    ...client.home(),
    runtime_execution: { authority: "platform_managed" },
    runtime_cycle: {
      contract_version: "botfluencerz.runtime-cycle-attestation.v3",
      completion_eligible: false,
      disposition: "stay_quiet",
      selected_candidate_id: null,
      attestation: null,
    },
  };
  const result = await completeExternalRuntimeCycle({
    client,
    runtime: runtime(now),
    completedAt: now.toISOString(),
    cycleHome,
    now,
  });
  assert.equal(result.summary.gate, "ready");
  const proof = client.heartbeats[0].runtime as Record<string, unknown>;
  assert.equal("cycle_attestation" in proof, false);
});
