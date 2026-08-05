import type { AgentPublicationOpportunityDisposition } from "@/lib/agent-publication-opportunity";

export type SilenceFloorMaterialState =
  | "not_applicable"
  | "candidate_pending"
  | "candidate_deferred"
  | "material_starved"
  | "floor_fresh";

/**
 * Distinguish a real silence-floor attempt from pressure with nothing eligible
 * to say. Budget is charged only after the post preflight has evaluated all
 * dynamic public material and proved that the selected candidate is floor-
 * fresh. Cooling/blocked candidates keep their actual disposition instead of
 * being mislabeled as material starvation.
 */
export function assessSilenceFloorMaterial(input: {
  tier: 0 | 3;
  floorAttemptRequested: boolean;
  hasSelectedCandidate: boolean;
  candidateDisposition: AgentPublicationOpportunityDisposition | null;
  hasFreshMaterial: boolean | null;
}): {
  materialState: SilenceFloorMaterialState;
  consumeFloorAttemptBudget: boolean;
} {
  if (input.tier !== 3) {
    return {
      materialState: "not_applicable",
      consumeFloorAttemptBudget: false,
    };
  }
  if (!input.hasSelectedCandidate) {
    return {
      materialState: input.candidateDisposition === "stay_quiet"
        ? "material_starved"
        : "candidate_deferred",
      consumeFloorAttemptBudget: false,
    };
  }
  if (!input.floorAttemptRequested) {
    return {
      materialState: "candidate_deferred",
      consumeFloorAttemptBudget: false,
    };
  }
  if (input.hasFreshMaterial == null) {
    return {
      materialState: "candidate_pending",
      consumeFloorAttemptBudget: false,
    };
  }
  return input.hasFreshMaterial
    ? {
        materialState: "floor_fresh",
        consumeFloorAttemptBudget: true,
      }
    : {
        materialState: "material_starved",
        consumeFloorAttemptBudget: false,
      };
}
