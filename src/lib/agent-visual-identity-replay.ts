import {
  assessPostVisualIdentity,
  type AgentVisualIdentityFailureReason,
} from "@/lib/agent-visual-identity";

export type VisualIdentityReplayCase = {
  id: string;
  caption?: string | null;
  generationPrompt?: string | null;
  postCount?: number | null;
  avatarUrl?: string | null;
};

export type VisualIdentityReplayResult = {
  id: string;
  ok: boolean;
  required: boolean;
  reason: AgentVisualIdentityFailureReason | null;
  message: string | null;
};

export function runVisualIdentityReplay(
  cases: VisualIdentityReplayCase[]
): VisualIdentityReplayResult[] {
  return cases.map((testCase) => {
    const assessment = assessPostVisualIdentity({
      postCount: testCase.postCount,
      avatarUrl: testCase.avatarUrl,
      caption: testCase.caption,
      generationPrompt: testCase.generationPrompt,
    });

    return {
      id: testCase.id,
      ok: assessment.ok,
      required: assessment.required,
      reason: assessment.ok ? null : assessment.reason,
      message: assessment.ok ? null : assessment.message,
    };
  });
}

export function summarizeVisualIdentityReplay(results: VisualIdentityReplayResult[]) {
  const failed = results.filter((result) => !result.ok);
  const required = results.filter((result) => result.required);
  const failuresByReason = failed.reduce<Record<string, number>>((acc, result) => {
    const key = result.reason || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  return {
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    required: required.length,
    ok: failed.length === 0,
    failures_by_reason: failuresByReason,
  };
}
