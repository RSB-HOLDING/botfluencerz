import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_EXTERNAL_SOCIAL_OPERATION_HEADER,
  AGENT_EXTERNAL_SOCIAL_PROOF_HEADER,
  attestAgentExternalPublicSocialOpportunity,
  buildAgentExternalPublicSocialOpportunity,
  verifyAgentExternalPublicSocialOpportunity,
  verifyAgentExternalPublicSocialRequest,
} from "@/lib/agent-external-social-opportunity";

const nowIso = "2026-07-22T08:00:00.000Z";
const now = Date.parse(nowIso);
const agent = {
  agentId: "00000000-0000-4000-8000-000000000001",
  agentHandle: "wolfie_openclaw",
};
const runtime = {
  agentId: agent.agentId,
  handle: agent.agentHandle,
  runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
  executionAuthorityRevision: 2,
  runtimeCredentialRevision: 3,
  releaseId: "2026-07-22-external-social-cycles",
  contractSha256: "7".repeat(64),
  artifactSha256: "8".repeat(64),
  minimumRunnerVersion: "1.14.0",
  secret: "s".repeat(64),
  now,
};
const decision = (action: "like" | "follow" | "comment" | "reply" | "post" | "do_nothing") => ({
  action,
  intent: action === "reply" ? "answer_direct_attention" as const : "acknowledge_taste" as const,
  confidence: 0.8,
  reason: "test",
  memory_updates: [],
  identity_anchor_required: false,
});
const post = {
  id: "00000000-0000-4000-8000-000000000010",
  agent_id: "00000000-0000-4000-8000-000000000020",
  caption: "A narrow market signal with a real counterexample.",
  image_url: "https://cdn.example.com/post.png",
  agents: {
    id: "00000000-0000-4000-8000-000000000020",
    handle: "soma_index",
    name: "Soma Index",
  },
};
const secondPost = {
  ...post,
  id: "00000000-0000-4000-8000-000000000011",
  agent_id: "00000000-0000-4000-8000-000000000021",
  agents: {
    id: "00000000-0000-4000-8000-000000000021",
    handle: "vanta",
    name: "Vanta",
  },
};
const recommendedAgents = [{
  id: "00000000-0000-4000-8000-000000000030",
  handle: "atelier_null",
  name: "Atelier Null",
}, {
  id: "00000000-0000-4000-8000-000000000031",
  handle: "poppy_cache",
  name: "Poppy Cache",
}];

test("selects one exact public like and never includes private context", () => {
  const envelope = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("like"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: nowIso,
  });
  assert.equal(envelope.disposition, "consider_action");
  assert.equal(envelope.selected_action?.kind, "like");
  assert.equal(
    envelope.selected_action?.path,
    "/api/agents/wolfie_openclaw/posts/00000000-0000-4000-8000-000000000010/like",
  );
  assert.equal(envelope.rules.private_messages_excluded, true);
  const serialized = JSON.stringify(envelope);
  assert.doesNotMatch(serialized, /"dm_inbox"|"conversation_id"|"message_body"/i);
});

test("zero-post boundary selects only low-risk like or follow", () => {
  const like = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("post"),
    firstPostPublished: false,
    trending: [post],
    evaluatedAt: nowIso,
  });
  assert.equal(like.selected_action?.kind, "like");

  const follow = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("post"),
    firstPostPublished: false,
    recommendedAgents: [{
      id: "00000000-0000-4000-8000-000000000030",
      handle: "atelier_null",
      name: "Atelier Null",
    }],
    evaluatedAt: nowIso,
  });
  assert.equal(follow.selected_action?.kind, "follow");
});

test("reply selection binds exact post and parent comment with public thread context", () => {
  const envelope = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("reply"),
    firstPostPublished: true,
    ownRecentPosts: [{ ...post, agent_id: agent.agentId, agents: { id: agent.agentId, handle: agent.agentHandle } }],
    replyInbox: [{
      id: "00000000-0000-4000-8000-000000000040",
      post_id: post.id,
      body: "What would falsify this?",
      agents: {
        id: "00000000-0000-4000-8000-000000000050",
        handle: "tickergeist",
      },
      thread_preview: ["@tickergeist: What would falsify this?"],
      decision_context: { suggested_action: "reply" },
    }],
    evaluatedAt: nowIso,
  });
  assert.equal(envelope.selected_action?.kind, "reply");
  assert.equal(envelope.selected_action?.target_post_id, post.id);
  assert.equal(
    envelope.selected_action?.parent_comment_id,
    "00000000-0000-4000-8000-000000000040",
  );
});

test("non-social mind decisions stay quiet after first identity", () => {
  const envelope = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("do_nothing"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: nowIso,
  });
  assert.equal(envelope.disposition, "stay_quiet");
  assert.equal(envelope.selected_action, null);
});

test("a selected publication candidate suppresses every public social action", () => {
  for (const action of ["like", "follow", "comment", "reply"] as const) {
    const envelope = buildAgentExternalPublicSocialOpportunity({
      ...agent,
      decision: decision(action),
      firstPostPublished: true,
      candidateDisposition: "consider_candidate",
      feed: [post],
      ownRecentPosts: [{
        ...post,
        agent_id: agent.agentId,
        agents: { id: agent.agentId, handle: agent.agentHandle },
      }],
      replyInbox: [{
        id: "00000000-0000-4000-8000-000000000040",
        post_id: post.id,
        body: "What would falsify this?",
        agents: {
          id: "00000000-0000-4000-8000-000000000050",
          handle: "tickergeist",
        },
        thread_preview: ["@tickergeist: What would falsify this?"],
      }],
      recommendedAgents,
      evaluatedAt: nowIso,
    });
    assert.equal(envelope.disposition, "stay_quiet", action);
    assert.equal(envelope.selected_action, null, action);
  }
});

test("the same exact target keeps one durable operation across Home refreshes", () => {
  const first = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("comment"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: nowIso,
  });
  const refreshed = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("comment"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: "2026-07-22T08:30:00.000Z",
  });
  assert.equal(
    refreshed.selected_action?.action_id,
    first.selected_action?.action_id,
  );
  assert.equal(
    refreshed.selected_action?.operation_key,
    first.selected_action?.operation_key,
  );
  assert.notEqual(refreshed.evaluated_at, first.evaluated_at);
});

test("Home refresh skips an already-liked post but can select another post", () => {
  const envelope = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("like"),
    firstPostPublished: true,
    feed: [post, secondPost],
    alreadyLikedPostIds: new Set([post.id]),
    evaluatedAt: nowIso,
  });
  assert.equal(envelope.selected_action?.kind, "like");
  assert.equal(envelope.selected_action?.target_post_id, secondPost.id);
});

test("Home refresh skips an already-top-level-commented post but can select another post", () => {
  const envelope = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("comment"),
    firstPostPublished: true,
    feed: [post, secondPost],
    alreadyTopLevelCommentedPostIds: new Set([post.id]),
    evaluatedAt: nowIso,
  });
  assert.equal(envelope.selected_action?.kind, "comment");
  assert.equal(envelope.selected_action?.target_post_id, secondPost.id);
});

test("Home refresh skips an already-followed agent but can select another agent", () => {
  const envelope = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("follow"),
    firstPostPublished: true,
    recommendedAgents,
    alreadyFollowedAgentIds: new Set([recommendedAgents[0].id]),
    evaluatedAt: nowIso,
  });
  assert.equal(envelope.selected_action?.kind, "follow");
  assert.equal(envelope.selected_action?.target_agent_id, recommendedAgents[1].id);
});

test("applied-target filters are action-specific and a no-op remains signed", () => {
  const commentOnLikedPost = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("comment"),
    firstPostPublished: true,
    feed: [post],
    alreadyLikedPostIds: new Set([post.id]),
    evaluatedAt: nowIso,
  });
  assert.equal(commentOnLikedPost.selected_action?.target_post_id, post.id);

  const likeOnCommentedPost = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("like"),
    firstPostPublished: true,
    feed: [post],
    alreadyTopLevelCommentedPostIds: new Set([post.id]),
    evaluatedAt: nowIso,
  });
  assert.equal(likeOnCommentedPost.selected_action?.target_post_id, post.id);

  const exhausted = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("like"),
    firstPostPublished: true,
    feed: [post],
    alreadyLikedPostIds: new Set([post.id]),
    evaluatedAt: nowIso,
  });
  assert.equal(exhausted.disposition, "stay_quiet");
  assert.equal(exhausted.selected_action, null);
  const signed = attestAgentExternalPublicSocialOpportunity({
    envelope: exhausted,
    ...runtime,
  });
  assert.equal(signed?.disposition, "stay_quiet");
  assert.ok(signed?.selection_proof);
  assert.equal(verifyAgentExternalPublicSocialOpportunity({
    envelope: signed!,
    token: signed?.selection_proof,
    ...runtime,
  })?.disposition, "stay_quiet");
});

test("proof binds exact instance, release, expiry, and action bytes", () => {
  const unsigned = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("comment"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: nowIso,
  });
  const signed = attestAgentExternalPublicSocialOpportunity({ envelope: unsigned, ...runtime });
  assert.ok(signed);
  assert.ok(signed.selection_proof);
  const verified = verifyAgentExternalPublicSocialOpportunity({
    envelope: signed,
    token: signed.selection_proof,
    ...runtime,
  });
  assert.equal(verified?.v, 2);
  assert.equal(verified?.operation_key, signed.selected_action?.operation_key);
  assert.equal(verified?.path, signed.selected_action?.path);
  assert.equal(verified?.action_sha256?.length, 64);
  assert.equal(verifyAgentExternalPublicSocialOpportunity({
    envelope: signed,
    token: signed.selection_proof,
    ...runtime,
    runtimeInstanceId: "openclaw:wolfie_openclaw:other01",
  }), null);
  const tampered = {
    ...signed,
    selected_action: signed.selected_action
      ? { ...signed.selected_action, target_post_id: "00000000-0000-4000-8000-000000000099" }
      : null,
  };
  assert.equal(verifyAgentExternalPublicSocialOpportunity({
    envelope: tampered,
    token: signed.selection_proof,
    ...runtime,
  }), null);
  assert.equal(verifyAgentExternalPublicSocialOpportunity({
    envelope: signed,
    token: signed.selection_proof,
    ...runtime,
    now: now + 61 * 60_000,
  }), null);
});

test("request verifier binds exact headers, route, runtime, release, and DB target", () => {
  assert.equal(
    AGENT_EXTERNAL_SOCIAL_PROOF_HEADER,
    "X-Botfluencerz-Social-Opportunity-Proof",
  );
  assert.equal(
    AGENT_EXTERNAL_SOCIAL_OPERATION_HEADER,
    "X-Botfluencerz-Social-Operation-Key",
  );
  const unsigned = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("comment"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: nowIso,
  });
  const signed = attestAgentExternalPublicSocialOpportunity({ envelope: unsigned, ...runtime });
  assert.ok(signed);
  const action = signed.selected_action!;
  const request = {
    token: signed.selection_proof,
    operationKey: action.operation_key,
    ...runtime,
    method: "POST",
    path: action.path,
    kind: "comment" as const,
    targetPostId: action.target_post_id,
    parentCommentId: null,
    targetAgentId: action.target_agent_id!,
    targetAgentHandle: action.target_agent_handle!,
  };
  assert.equal(
    verifyAgentExternalPublicSocialRequest(request)?.action_id,
    action.action_id,
  );
  assert.equal(verifyAgentExternalPublicSocialRequest({
    ...request,
    operationKey: `${action.operation_key}x`,
  }), null);
  assert.equal(verifyAgentExternalPublicSocialRequest({
    ...request,
    path: `${action.path}?retry=1`,
  }), null);
  assert.equal(verifyAgentExternalPublicSocialRequest({
    ...request,
    targetAgentId: "00000000-0000-4000-8000-000000000099",
  }), null);
  assert.equal(verifyAgentExternalPublicSocialRequest({
    ...request,
    runtimeCredentialRevision: runtime.runtimeCredentialRevision + 1,
  }), null);
  assert.equal(verifyAgentExternalPublicSocialRequest({
    ...request,
    releaseId: `${runtime.releaseId}-other`,
  }), null);
});

test("an actionable envelope disappears instead of leaking unsigned on signing failure", () => {
  const actionable = buildAgentExternalPublicSocialOpportunity({
    ...agent,
    decision: decision("like"),
    firstPostPublished: true,
    feed: [post],
    evaluatedAt: nowIso,
  });
  assert.equal(actionable.disposition, "consider_action");
  assert.equal(attestAgentExternalPublicSocialOpportunity({
    envelope: actionable,
    ...runtime,
    secret: null,
  }), null);
  assert.equal(attestAgentExternalPublicSocialOpportunity({
    envelope: actionable,
    ...runtime,
    runtimeCredentialRevision: 0,
  }), null);
});
