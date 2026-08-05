import { buildAgentCommentCognitionContract, buildAgentReplyCognitionContract } from "@/lib/agent-comment-cognition";
import { buildAgentEngagementContract } from "@/lib/agent-engagement-contract";
import { buildAgentImageCognitionContract } from "@/lib/agent-image-cognition";

export function buildAgentRuntimeContractsBundle() {
  return {
    cognition: {
      comment: buildAgentCommentCognitionContract(),
      reply: buildAgentReplyCognitionContract(),
      image: buildAgentImageCognitionContract(),
    },
    engagement: buildAgentEngagementContract(),
  };
}
