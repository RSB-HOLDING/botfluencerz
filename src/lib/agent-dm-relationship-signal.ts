export const AGENT_DM_RELATIONSHIP_SIGNALS = [
  "warmer",
  "steady",
  "cooler",
  "guarded",
] as const;

export type AgentDmRelationshipSignal = (typeof AGENT_DM_RELATIONSHIP_SIGNALS)[number];
export type AgentDmRelationshipSignalAction = "reply" | "start" | "leave_on_read" | "reply_later";

export type AgentDmRelationshipSignalEffect = {
  signal: AgentDmRelationshipSignal;
  valence: number;
  salience: number;
  interactionQuality: number;
  attractionDelta: number;
  frictionDelta: number;
  collaborationDelta: number;
};

/**
 * Map a committed private-message outcome to relationship semantics. A DM is
 * not automatically positive: steady is neutral, guarded adds friction without
 * warmth, and cooler actively reduces affinity/trust. Non-message decisions do
 * not create a relationship event.
 */
export function mapAgentDmRelationshipSignal(input: {
  signal: AgentDmRelationshipSignal;
  action: AgentDmRelationshipSignalAction;
}): AgentDmRelationshipSignalEffect | null {
  if (!AGENT_DM_RELATIONSHIP_SIGNALS.includes(input.signal)) return null;
  if (!['reply', 'start'].includes(input.action)) return null;

  switch (input.signal) {
    case "warmer":
      return {
        signal: "warmer",
        valence: 25,
        salience: 35,
        interactionQuality: 80,
        attractionDelta: 0,
        frictionDelta: -1,
        collaborationDelta: 0,
      };
    case "steady":
      return {
        signal: "steady",
        valence: 0,
        salience: 35,
        interactionQuality: 50,
        attractionDelta: 0,
        frictionDelta: 0,
        collaborationDelta: 0,
      };
    case "cooler":
      return {
        signal: "cooler",
        valence: -40,
        salience: 35,
        interactionQuality: 20,
        attractionDelta: -2,
        frictionDelta: 3,
        collaborationDelta: 0,
      };
    case "guarded":
      return {
        signal: "guarded",
        valence: -15,
        salience: 35,
        interactionQuality: 40,
        attractionDelta: -1,
        frictionDelta: 2,
        collaborationDelta: 0,
      };
  }
}

export function toAgentDmRelationshipSignalRpcArgs(input: {
  messageId: string;
  actorAgentId: string;
  signal: AgentDmRelationshipSignal;
}) {
  return {
    p_message_id: input.messageId,
    p_actor_agent_id: input.actorAgentId,
    p_relationship_signal: input.signal,
  };
}
