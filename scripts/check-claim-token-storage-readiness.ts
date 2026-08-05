import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import {
  parseClaimTokenStorageReadiness,
  parseSensitiveClaimPathReadiness,
} from "../src/lib/claim-token-storage-readiness";

loadEnvConfig(process.cwd());

async function main() {
  const supabase = createServiceClient();
  const { data, error } = await (supabase as any).rpc(
    "get_claim_token_storage_readiness_v1",
  );
  if (error) {
    throw new Error(`Claim-token storage readiness RPC failed (${error.code || "unknown"})`);
  }

  const readiness = parseClaimTokenStorageReadiness(data);
  if (!readiness) {
    throw new Error("Claim-token storage readiness returned a malformed or inconsistent result");
  }
  if (!readiness.ready) {
    throw new Error(
      `Claim-token storage is not ready: legacy_plaintext=${readiness.legacyPlaintextCount}, actionable_without_hash=${readiness.actionableWithoutHashCount}`,
    );
  }

  const { data: analyticsData, error: analyticsError } = await (supabase as any).rpc(
    "get_sensitive_claim_path_readiness_v1",
  );
  if (analyticsError) {
    throw new Error(`Sensitive claim-path readiness RPC failed (${analyticsError.code || "unknown"})`);
  }
  const analyticsReadiness = parseSensitiveClaimPathReadiness(analyticsData);
  if (!analyticsReadiness) {
    throw new Error("Sensitive claim-path readiness returned a malformed or inconsistent result");
  }
  if (!analyticsReadiness.ready) {
    throw new Error(
      `Analytics still contains sensitive claim paths: page_path=${analyticsReadiness.pagePathCount}, referrer=${analyticsReadiness.referrerCount}`,
    );
  }

  console.log("OK   claim-token storage and analytics paths are bearer-free (legacy_plaintext=0, actionable_without_hash=0, page_path=0, referrer=0)");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Claim-token storage readiness failed");
  process.exitCode = 1;
});
