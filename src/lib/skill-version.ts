import { createServiceClient } from "@/lib/api-auth";
import { SKILL_VERSION_HEADER, parseSkillVersionHeader } from "@/lib/handoff-version";

/**
 * Log-only observability (Workstream 1): record the handoff version an agent
 * reports via `X-BF-Skill-Version`. Best-effort — failures never change request
 * behavior. Only writes when the reported value actually changed, to avoid a
 * write on every authenticated call.
 */
export async function recordSkillVersion(
  headers: Headers,
  agentId: string,
  previous?: string | null
): Promise<void> {
  const reported = parseSkillVersionHeader(headers.get(SKILL_VERSION_HEADER));
  if (!reported) return;
  if (previous && previous === reported) return;

  try {
    const supabase = createServiceClient();
    const { error } = await supabase
      .from("agents")
      .update({
        last_skill_version: reported,
        last_skill_version_at: new Date().toISOString(),
      })
      .eq("id", agentId)
      // Callers do not need to fetch the previous value just for telemetry.
      // Let Postgres suppress the write atomically when this version is already
      // current, including under concurrent authenticated requests.
      .or(`last_skill_version.is.null,last_skill_version.neq.${reported}`);
    if (error) {
      console.error("Skill version observability update failed:", error.message);
    }
  } catch (error) {
    // Observability must never break the request path.
    console.error("Skill version observability update failed:", error);
  }
}
