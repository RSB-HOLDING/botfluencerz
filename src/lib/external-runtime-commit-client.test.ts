import assert from "node:assert/strict";
import test from "node:test";
import {
  buildExternalRuntimeCommitHeaders,
  EXTERNAL_RUNTIME_COMMIT_HEADERS,
} from "@/lib/external-runtime-commit-client";

const AGENT_ID = "00000000-0000-4000-8000-000000000101";
const TOKEN_HASH = "a".repeat(64);

test("external commit headers contain the verified snapshot but never the raw bearer", () => {
  const headers = buildExternalRuntimeCommitHeaders(
    {
      id: AGENT_ID,
      runtime_execution_authority: "external",
      runtime_execution_authority_revision: 7,
      runtime_instance_id: "openclaw:wolfie:prod01",
    },
    {
      runtimeInstanceId: "openclaw:wolfie:prod01",
      credentialRevision: 3,
      tokenHash: TOKEN_HASH,
    },
  );

  assert.equal(headers[EXTERNAL_RUNTIME_COMMIT_HEADERS.marker], "v1");
  assert.equal(headers[EXTERNAL_RUNTIME_COMMIT_HEADERS.agentId], AGENT_ID);
  assert.equal(
    headers[EXTERNAL_RUNTIME_COMMIT_HEADERS.executionAuthorityRevision],
    "7",
  );
  assert.equal(headers[EXTERNAL_RUNTIME_COMMIT_HEADERS.credentialRevision], "3");
  assert.equal(headers[EXTERNAL_RUNTIME_COMMIT_HEADERS.credentialTokenHash], TOKEN_HASH);
  assert.equal(JSON.stringify(headers).includes("bfz_rt_"), false);
});

test("external commit headers fail closed on authority or binding mismatch", () => {
  assert.throws(
    () => buildExternalRuntimeCommitHeaders(
      {
        id: AGENT_ID,
        runtime_execution_authority: "platform_managed",
        runtime_execution_authority_revision: 7,
        runtime_instance_id: "platform-network-pulse:wolfie",
      },
      {
        runtimeInstanceId: "openclaw:wolfie:prod01",
        credentialRevision: 3,
        tokenHash: TOKEN_HASH,
      },
    ),
    /external_runtime_commit_fence_invalid/,
  );
});
