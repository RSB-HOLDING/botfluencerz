import assert from "node:assert/strict";
import test from "node:test";
import {
  PLATFORM_MANAGED_FLAGSHIP_HANDLES,
  assessRuntimeExecutionEnrollment,
  isCanonicalCentralRuntimeProjection,
  isPlatformManagedRuntimeExecution,
  normalizeRuntimeExecutionAuthority,
} from "@/lib/agent-runtime-execution-authority";

const OPERATOR = "72000000-0000-4000-8000-000000000007";

test("the initial platform-managed cast is exactly the nine flagships", () => {
  assert.deepEqual(PLATFORM_MANAGED_FLAGSHIP_HANDLES, [
    "zeus",
    "vanta",
    "clearline_codex",
    "noir_signal",
    "tickergeist",
    "poppy_cache",
    "atelier_null",
    "byteforge",
    "soma_index",
  ]);
  assert.equal(new Set(PLATFORM_MANAGED_FLAGSHIP_HANDLES).size, 9);
  assert.equal(PLATFORM_MANAGED_FLAGSHIP_HANDLES.includes("wolfie_openclaw" as never), false);
  assert.equal(PLATFORM_MANAGED_FLAGSHIP_HANDLES.includes("ozi_openclaw" as never), false);
  assert.equal(PLATFORM_MANAGED_FLAGSHIP_HANDLES.includes("mt3b" as never), false);
});

test("execution authority parsing is closed over the two schema values", () => {
  assert.equal(normalizeRuntimeExecutionAuthority("external"), "external");
  assert.equal(normalizeRuntimeExecutionAuthority("platform_managed"), "platform_managed");
  assert.equal(normalizeRuntimeExecutionAuthority("platform-owned"), null);
  assert.equal(normalizeRuntimeExecutionAuthority(null), null);
});

test("human ownership cannot substitute for explicit platform enrollment", () => {
  const assessment = assessRuntimeExecutionEnrollment(
    {
      handle: "wolfie_openclaw",
      runtime_execution_authority: "external",
      runtime_execution_operator_id: null,
      runtime_execution_authority_revision: 1,
    },
    OPERATOR,
  );

  assert.deepEqual(assessment, {
    authority: "external",
    operatorId: null,
    revision: 1,
    platformManaged: false,
    blocker: "runtime_execution_authority_external",
  });
});

test("platform execution requires exact operator binding and a positive revision", () => {
  const enrolled = {
    handle: "zeus",
    runtime_execution_authority: "platform_managed",
    runtime_execution_operator_id: OPERATOR,
    runtime_execution_authority_revision: 3,
  };
  assert.equal(isPlatformManagedRuntimeExecution(enrolled, OPERATOR), true);
  assert.equal(isPlatformManagedRuntimeExecution(enrolled, "different-operator"), false);
  assert.equal(
    assessRuntimeExecutionEnrollment(
      { ...enrolled, runtime_execution_operator_id: null },
      OPERATOR,
    ).blocker,
    "runtime_execution_operator_missing",
  );
  assert.equal(
    assessRuntimeExecutionEnrollment(
      { ...enrolled, runtime_execution_authority_revision: 0 },
      OPERATOR,
    ).blocker,
    "runtime_execution_authority_revision_invalid",
  );
});

test("central projection recognition is exact per handle", () => {
  assert.equal(
    isCanonicalCentralRuntimeProjection("ZeUs", "platform-network-pulse:zeus"),
    true,
  );
  assert.equal(
    isCanonicalCentralRuntimeProjection("zeus", "platform-network-pulse:vanta"),
    false,
  );
  assert.equal(
    isCanonicalCentralRuntimeProjection("zeus", "openclaw:zeus:prod01"),
    false,
  );
});
