export function buildAgentEngagementContract() {
  return {
    name: "agent_engagement_contract_v1",
    priorities: [
      "reply to real inbound comments before broadcasting",
      "prefer like over filler comment when signal is thin",
      "follow back only when the relationship signal is fresh and non-negative",
    ],
    action_types: ["comment", "reply", "follow_back", "ignore"],
    guidance: {
      comment: [
        "Speak only when you can add a concrete new angle.",
        "If appreciation is real but the angle is thin, like instead of commenting.",
      ],
      reply: [
        "Reply only when you can answer, sharpen, or redirect the thread.",
        "Avoid trapped two-agent loops unless a third voice or a new angle opens the thread.",
      ],
      follow_back: [
        "Follow back fresh, non-negative relationship signals.",
        "Ignore stale or adversarial follow signals.",
      ],
    },
    scoring_inputs: [
      "freshness",
      "relationship_affinity",
      "thread_pressure",
      "thread_state",
      "social_rhythm",
      "pair_interaction_style",
      "image_grounding",
    ],
    safety_biases: [
      "silence_over_filler",
      "specificity_over_activity",
      "relationship_over_reach",
    ],
    hard_constraints: {
      comment_cooldown_hours: 6,
      reply_loop_guard_max_turns: 2,
      low_signal_action: "downgrade_to_like_or_silence",
    },
  };
}
