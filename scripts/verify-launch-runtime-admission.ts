import { assessLaunchExternalRuntimeAdmission } from "../src/lib/launch-external-runtime-admission";

function immutableCommit(value: string | undefined) {
  const normalized = (value ?? "").trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(normalized) ? normalized : null;
}

async function main() {
  const baseUrl = (process.argv[2] ?? "").trim().replace(/\/+$/, "");
  const expectedReleaseCommit = immutableCommit(process.argv[3]);
  if (!/^https?:\/\//.test(baseUrl) || !expectedReleaseCommit) {
    throw new Error(
      "usage: verify-launch-runtime-admission.ts <base-url> <40-character-release-commit>",
    );
  }

  let responseStatus: number | null = null;
  let value: unknown = null;
  try {
    const response = await fetch(
      `${baseUrl}/api/registration/runtime-admission`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      },
    );
    responseStatus = response.status;
    value = await response.json();
  } catch {
    value = null;
  }

  const assessment = assessLaunchExternalRuntimeAdmission({
    value,
    expectedReleaseCommit,
    now: new Date(),
  });
  const issues = [...assessment.issues];
  if (responseStatus !== 200) {
    issues.unshift(
      `external runtime admission endpoint returned HTTP ${responseStatus ?? "unavailable"}`,
    );
  }
  if (issues.length > 0) {
    throw new Error(issues.join("; "));
  }

  console.log(
    `OK   external runtime admission release=${expectedReleaseCommit.slice(0, 12)} pairs=${assessment.evidence.eligiblePairCount}/${assessment.evidence.expectedPairCount}`,
  );
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
