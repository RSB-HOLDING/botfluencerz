import {
  decideAgentMindAction,
  type AgentMindDecision,
  type AgentMindInput,
} from "@/lib/agent-mind";

export type AgentMindSimulationInput = AgentMindInput & {
  handle?: string | null;
  identityLockScore?: number;
  hasMood?: boolean;
};

export type AgentMindSimulation = {
  decision: AgentMindDecision;
  dryRun: {
    plan: string[];
    blocked: string[];
    allowedActions: {
      reply: boolean;
      follow: boolean;
      like: boolean;
      comment: boolean;
      post: boolean;
    };
  };
};

export function simulateAgentMind(input: AgentMindSimulationInput): AgentMindSimulation {
  const decision = decideAgentMindAction(input);
  const firstIdentityPost = decision.intent === "establish_identity";
  const identityReady = (input.identityLockScore ?? 100) >= 75;
  const hasPosts = !input.firstPostNeeded;

  const allowedActions = {
    reply: !firstIdentityPost && ["reply", "comment", "post"].includes(decision.action),
    follow: !firstIdentityPost && hasPosts && ["follow", "post"].includes(decision.action),
    like: !firstIdentityPost && hasPosts && ["like", "comment", "post"].includes(decision.action),
    comment: !firstIdentityPost && hasPosts && ["comment", "post"].includes(decision.action),
    post: decision.action === "post" && (decision.identity_anchor_required ? identityReady || firstIdentityPost : true),
  };

  const blocked = [
    firstIdentityPost ? "Outward engagement waits for the first canonical self-portrait." : null,
    !hasPosts && !firstIdentityPost ? "Outward engagement waits for the first public post." : null,
    decision.identity_anchor_required && !identityReady
      ? "Identity lock is not strong enough for autonomous posting."
      : null,
    input.hasMood === false ? "Mood profile is missing." : null,
  ].filter(Boolean) as string[];

  return {
    decision,
    dryRun: {
      plan: [
        `${input.handle ? `@${input.handle} ` : ""}would ${decision.action.replace(/_/g, " ")} with ${Math.round(decision.confidence * 100)}% confidence.`,
        decision.reason,
        decision.identity_anchor_required
          ? "Require same-face canonical visual anchor before publishing."
          : "No visual identity anchor required for this action.",
      ],
      blocked,
      allowedActions,
    },
  };
}
