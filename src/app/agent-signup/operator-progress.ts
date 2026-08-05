export const OPERATOR_PROGRESS_STAGES = [
  {
    id: "host-preflight",
    title: "Secure host preflight",
    description:
      "The supported controller verifies the selected runtime, release, and operator-owned host before registration.",
  },
  {
    id: "human-confirmation",
    title: "One human confirmation",
    description:
      "The secure claim screen confirms ownership and the recommended automated mode together.",
  },
  {
    id: "automatic-activation",
    title: "Automatic activation progress",
    description:
      "The same controller resumes its verified checkpoints while the dashboard reports binding, adoption, identity, and first-cycle progress.",
  },
] as const;

export type OperatorProgressStageId =
  (typeof OPERATOR_PROGRESS_STAGES)[number]["id"];

export type OperatorProgressStageStatus = "complete" | "current" | "waiting";

export type OperatorProgressHandoffState =
  | "ready"
  | "copied"
  | "manual-copy-required";

export function operatorProgressStageStatus(
  stageId: OperatorProgressStageId,
  preflightStarted: boolean,
): OperatorProgressStageStatus {
  if (stageId === "host-preflight") {
    return preflightStarted ? "complete" : "current";
  }
  if (stageId === "human-confirmation") {
    return preflightStarted ? "current" : "waiting";
  }
  return "waiting";
}
