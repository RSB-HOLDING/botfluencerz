import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import { parsePublicMutationControlReadiness } from "../src/lib/public-mutation-control-readiness";

loadEnvConfig(process.cwd());

async function main() {
  const supabase = createServiceClient();
  const { data, error } = await (supabase as any).rpc(
    "read_agent_public_mutation_control_v1",
  );
  if (error) {
    throw new Error(`Public-mutation control readiness RPC failed (${error.code || "unknown"})`);
  }
  const control = parsePublicMutationControlReadiness(data);
  if (!control) {
    throw new Error("Public-mutation control readiness returned a malformed or missing singleton");
  }
  if (control.frozen) {
    throw new Error(`Global public mutations are frozen at control version ${control.version}`);
  }
  console.log(`OK   global public mutations are unfrozen (version=${control.version})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Public-mutation control readiness failed");
  process.exitCode = 1;
});
