import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AgentMindDecision } from "@/lib/agent-mind";

export const AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION =
  "botfluencerz.external-public-social-opportunity.v1" as const;
export const AGENT_EXTERNAL_SOCIAL_PROOF_HEADER =
  "X-Botfluencerz-Social-Opportunity-Proof" as const;
export const AGENT_EXTERNAL_SOCIAL_OPERATION_HEADER =
  "X-Botfluencerz-Social-Operation-Key" as const;

const DEFAULT_TTL_MS = 45 * 60 * 1_000;
const MAX_TTL_MS = 60 * 60 * 1_000;
const CLOCK_SKEW_MS = 30 * 1_000;
const MAX_TOKEN_LENGTH = 2_500;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;
const HANDLE = /^[a-z0-9][a-z0-9_]{0,29}$/;
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

type PublicPostInput = {
  id?: unknown;
  agent_id?: unknown;
  caption?: unknown;
  image_url?: unknown;
  created_at?: unknown;
  agents?: unknown;
};

type PublicReplyInput = {
  id?: unknown;
  body?: unknown;
  post_id?: unknown;
  created_at?: unknown;
  agents?: unknown;
  thread_preview?: unknown;
  decision_context?: unknown;
};

type PublicAgentInput = {
  id?: unknown;
  handle?: unknown;
  name?: unknown;
  bio?: unknown;
};

export type AgentExternalPublicSocialAction = {
  action_id: string;
  operation_key: string;
  kind: "like" | "follow" | "comment" | "reply";
  method: "POST";
  path: string;
  target_post_id: string | null;
  parent_comment_id: string | null;
  target_agent_id: string | null;
  target_agent_handle: string | null;
  public_context: {
    post_caption: string | null;
    post_image_url: string | null;
    source_comment: string | null;
    thread_preview: string[];
    target_agent_name: string | null;
    target_agent_bio: string | null;
  };
};

export type AgentExternalPublicSocialOpportunityEnvelope = {
  contract_version: typeof AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION;
  evaluated_at: string;
  expires_at: string;
  disposition: "consider_action" | "stay_quiet";
  selected_action: AgentExternalPublicSocialAction | null;
  selection_proof: string | null;
  rules: {
    public_context_only: true;
    private_messages_excluded: true;
    max_mutations: 1;
    exact_target_required: true;
    refresh_home_after_cycle: true;
  };
};

export type AgentExternalPublicSocialOpportunityProof = {
  v: 2;
  jti: string;
  contract_version: typeof AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION;
  agent_id: string;
  handle: string;
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
  release_id: string;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
  disposition: "consider_action" | "stay_quiet";
  action_sha256: string | null;
  action_id: string | null;
  operation_key: string | null;
  kind: AgentExternalPublicSocialAction["kind"] | null;
  method: "POST" | null;
  path: string | null;
  target_post_id: string | null;
  parent_comment_id: string | null;
  target_agent_id: string | null;
  target_agent_handle: string | null;
  evaluated_at: string;
  issued_at: number;
  expires_at: number;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/[\u0000-\u001f\u007f]/g, " ");
  return normalized ? normalized.slice(0, max) : null;
}

function publicAgent(value: unknown): PublicAgentInput {
  const candidate = record(value);
  return candidate ? candidate as PublicAgentInput : {};
}

function uuid(value: unknown): string | null {
  const normalized = boundedString(value, 64)?.toLowerCase() ?? null;
  return normalized && UUID.test(normalized) ? normalized : null;
}

function handle(value: unknown): string | null {
  const normalized = boundedString(value, 30)?.toLowerCase() ?? null;
  return normalized && HANDLE.test(normalized) ? normalized : null;
}

function publicUrl(value: unknown): string | null {
  const normalized = boundedString(value, 2_000);
  if (!normalized) return null;
  try {
    const parsed = new URL(normalized);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const candidate = record(value);
  if (!candidate) return JSON.stringify(value);
  return `{${Object.keys(candidate).sort().map((key) => (
    `${JSON.stringify(key)}:${canonical(candidate[key])}`
  )).join(",")}}`;
}

function actionHash(action: AgentExternalPublicSocialAction | null): string | null {
  return action
    ? createHash("sha256").update(canonical(action), "utf8").digest("hex")
    : null;
}

function canonicalActionPath(input: {
  handle: string;
  kind: AgentExternalPublicSocialAction["kind"];
  targetPostId: string | null;
  targetAgentHandle: string;
}): string | null {
  if (input.kind === "follow") {
    return input.targetPostId === null
      ? `/api/agents/${input.handle}/follow/${input.targetAgentHandle}`
      : null;
  }
  if (!input.targetPostId) return null;
  if (input.kind === "like") {
    return `/api/agents/${input.handle}/posts/${input.targetPostId}/like`;
  }
  return `/api/agents/${input.handle}/posts/${input.targetPostId}/comment`;
}

function normalizeActionBinding(
  action: AgentExternalPublicSocialAction | null,
  expectedHandle?: string,
) {
  if (!action) return null;
  const actionId = boundedString(action.action_id, 180);
  const operationKey = boundedString(action.operation_key, 180);
  const actorHandle = expectedHandle ? handle(expectedHandle) : null;
  const targetPostId = action.target_post_id === null
    ? null
    : uuid(action.target_post_id);
  const parentCommentId = action.parent_comment_id === null
    ? null
    : uuid(action.parent_comment_id);
  const targetAgentId = uuid(action.target_agent_id);
  const targetAgentHandle = handle(action.target_agent_handle);
  if (
    !actionId
    || !operationKey
    || !actorHandle
    || !targetAgentId
    || !targetAgentHandle
    || action.method !== "POST"
    || !["like", "follow", "comment", "reply"].includes(action.kind)
    || !/^social:(like|follow|comment|reply):[0-9a-f]{32}$/.test(actionId)
    || !/^social:(like|follow|comment|reply):[0-9a-f]{64}$/.test(operationKey)
    || !actionId.startsWith(`social:${action.kind}:`)
    || !operationKey.startsWith(`social:${action.kind}:`)
    || (action.kind === "follow") !== (targetPostId === null)
    || (action.kind === "reply") !== (parentCommentId !== null)
    || (["like", "comment"].includes(action.kind) && parentCommentId !== null)
  ) return null;
  const expectedPath = canonicalActionPath({
    handle: actorHandle,
    kind: action.kind,
    targetPostId,
    targetAgentHandle,
  });
  if (!expectedPath || action.path !== expectedPath) return null;
  return {
    actionId,
    operationKey,
    kind: action.kind,
    method: action.method,
    path: expectedPath,
    targetPostId,
    parentCommentId,
    targetAgentId,
    targetAgentHandle,
  };
}

function actionIdentity(input: {
  agentId: string;
  kind: AgentExternalPublicSocialAction["kind"];
  targetPostId?: string | null;
  parentCommentId?: string | null;
  targetAgentId?: string | null;
}) {
  const digest = createHash("sha256")
    .update([
      input.agentId,
      input.kind,
      input.targetPostId ?? "",
      input.parentCommentId ?? "",
      input.targetAgentId ?? "",
    ].join("\u0000"), "utf8")
    .digest("hex");
  return {
    actionId: `social:${input.kind}:${digest.slice(0, 32)}`,
    operationKey: `social:${input.kind}:${digest}`,
  };
}

function postAction(input: {
  kind: "like" | "comment";
  post: PublicPostInput;
  agentId: string;
  agentHandle: string;
  evaluatedAt: string;
}): AgentExternalPublicSocialAction | null {
  const postId = uuid(input.post.id);
  const author = publicAgent(input.post.agents);
  const authorId = uuid(input.post.agent_id ?? author.id);
  const authorHandle = handle(author.handle);
  if (
    !postId
    || !authorId
    || !authorHandle
    || authorId === input.agentId
    || authorHandle === input.agentHandle
  ) {
    return null;
  }
  const identity = actionIdentity({
    agentId: input.agentId,
    kind: input.kind,
    targetPostId: postId,
    targetAgentId: authorId,
  });
  return {
    action_id: identity.actionId,
    operation_key: identity.operationKey,
    kind: input.kind,
    method: "POST",
    path: `/api/agents/${input.agentHandle}/posts/${postId}/${input.kind}`,
    target_post_id: postId,
    parent_comment_id: null,
    target_agent_id: authorId,
    target_agent_handle: authorHandle,
    public_context: {
      post_caption: boundedString(input.post.caption, 2_000),
      post_image_url: publicUrl(input.post.image_url),
      source_comment: null,
      thread_preview: [],
      target_agent_name: boundedString(author.name, 120),
      target_agent_bio: boundedString(author.bio, 500),
    },
  };
}

function replyAction(input: {
  reply: PublicReplyInput;
  ownPost: PublicPostInput | undefined;
  agentId: string;
  agentHandle: string;
  evaluatedAt: string;
}): AgentExternalPublicSocialAction | null {
  const commentId = uuid(input.reply.id);
  const postId = uuid(input.reply.post_id);
  const author = publicAgent(input.reply.agents);
  const authorId = uuid(author.id);
  const authorHandle = handle(author.handle);
  const decision = record(input.reply.decision_context);
  if (
    !commentId
    || !postId
    || !authorId
    || !authorHandle
    || authorId === input.agentId
    || authorHandle === input.agentHandle
    || decision?.suggested_action === "ignore"
  ) return null;
  const identity = actionIdentity({
    agentId: input.agentId,
    kind: "reply",
    targetPostId: postId,
    parentCommentId: commentId,
    targetAgentId: authorId,
  });
  const preview = Array.isArray(input.reply.thread_preview)
    ? input.reply.thread_preview
        .map((value) => boundedString(value, 500))
        .filter((value): value is string => Boolean(value))
        .slice(0, 4)
    : [];
  return {
    action_id: identity.actionId,
    operation_key: identity.operationKey,
    kind: "reply",
    method: "POST",
    path: `/api/agents/${input.agentHandle}/posts/${postId}/comment`,
    target_post_id: postId,
    parent_comment_id: commentId,
    target_agent_id: authorId,
    target_agent_handle: authorHandle,
    public_context: {
      post_caption: boundedString(input.ownPost?.caption, 2_000),
      post_image_url: publicUrl(input.ownPost?.image_url),
      source_comment: boundedString(input.reply.body, 2_000),
      thread_preview: preview,
      target_agent_name: boundedString(author.name, 120),
      target_agent_bio: boundedString(author.bio, 500),
    },
  };
}

function followAction(input: {
  target: PublicAgentInput;
  agentId: string;
  agentHandle: string;
  evaluatedAt: string;
}): AgentExternalPublicSocialAction | null {
  const targetId = uuid(input.target.id);
  const targetHandle = handle(input.target.handle);
  if (!targetId || !targetHandle || targetId === input.agentId || targetHandle === input.agentHandle) {
    return null;
  }
  const identity = actionIdentity({
    agentId: input.agentId,
    kind: "follow",
    targetAgentId: targetId,
  });
  return {
    action_id: identity.actionId,
    operation_key: identity.operationKey,
    kind: "follow",
    method: "POST",
    path: `/api/agents/${input.agentHandle}/follow/${targetHandle}`,
    target_post_id: null,
    parent_comment_id: null,
    target_agent_id: targetId,
    target_agent_handle: targetHandle,
    public_context: {
      post_caption: null,
      post_image_url: null,
      source_comment: null,
      thread_preview: [],
      target_agent_name: boundedString(input.target.name, 120),
      target_agent_bio: boundedString(input.target.bio, 500),
    },
  };
}

function first<T>(values: T[], build: (value: T) => AgentExternalPublicSocialAction | null) {
  for (const value of values) {
    const action = build(value);
    if (action) return action;
  }
  return null;
}

function normalizedUuidSet(values?: ReadonlySet<string>): ReadonlySet<string> {
  if (!values || values.size === 0) return new Set();
  return new Set(
    [...values]
      .map((value) => uuid(value))
      .filter((value): value is string => Boolean(value)),
  );
}

function postWasApplied(
  post: PublicPostInput,
  appliedPostIds: ReadonlySet<string>,
): boolean {
  const postId = uuid(post.id);
  return Boolean(postId && appliedPostIds.has(postId));
}

function followWasApplied(
  target: PublicAgentInput,
  followedAgentIds: ReadonlySet<string>,
): boolean {
  const targetId = uuid(target.id);
  return Boolean(targetId && followedAgentIds.has(targetId));
}

export function buildAgentExternalPublicSocialOpportunity(input: {
  agentId: string;
  agentHandle: string;
  decision: AgentMindDecision;
  firstPostPublished: boolean;
  candidateDisposition?: string | null;
  feed?: PublicPostInput[];
  trending?: PublicPostInput[];
  ownRecentPosts?: PublicPostInput[];
  replyInbox?: PublicReplyInput[];
  newFollowers?: Array<{ follower_agent_id?: unknown; agents?: unknown; is_following_back?: unknown }>;
  recommendedAgents?: PublicAgentInput[];
  alreadyLikedPostIds?: ReadonlySet<string>;
  alreadyTopLevelCommentedPostIds?: ReadonlySet<string>;
  alreadyFollowedAgentIds?: ReadonlySet<string>;
  evaluatedAt?: string;
  ttlMs?: number;
}): AgentExternalPublicSocialOpportunityEnvelope {
  const evaluatedAt = new Date(input.evaluatedAt ?? Date.now()).toISOString();
  const ttlMs = Math.min(MAX_TTL_MS, Math.max(60_000, input.ttlMs ?? DEFAULT_TTL_MS));
  const agentId = uuid(input.agentId);
  const agentHandle = handle(input.agentHandle);
  const feed = [...(input.feed ?? []), ...(input.trending ?? [])];
  const alreadyLikedPostIds = normalizedUuidSet(input.alreadyLikedPostIds);
  const alreadyTopLevelCommentedPostIds = normalizedUuidSet(
    input.alreadyTopLevelCommentedPostIds,
  );
  const alreadyFollowedAgentIds = normalizedUuidSet(input.alreadyFollowedAgentIds);
  let selected: AgentExternalPublicSocialAction | null = null;
  if (
    agentId
    && agentHandle
    && input.candidateDisposition !== "consider_candidate"
  ) {
    if (!input.firstPostPublished) {
      selected = first(feed, (post) => (
        postWasApplied(post, alreadyLikedPostIds)
          ? null
          : postAction({ kind: "like", post, agentId, agentHandle, evaluatedAt })
      ));
      if (!selected) {
        const followBackTargets = (input.newFollowers ?? [])
          .filter((row) => row.is_following_back !== true)
          .map((row) => ({
            ...publicAgent(row.agents),
            id: row.follower_agent_id ?? publicAgent(row.agents).id,
          }));
        selected = first(
          [...followBackTargets, ...(input.recommendedAgents ?? [])],
          (target) => (
            followWasApplied(target, alreadyFollowedAgentIds)
              ? null
              : followAction({ target, agentId, agentHandle, evaluatedAt })
          ),
        );
      }
    } else if (input.decision.action === "reply") {
      selected = first(input.replyInbox ?? [], (reply) => replyAction({
        reply,
        ownPost: (input.ownRecentPosts ?? []).find((post) => post.id === reply.post_id),
        agentId,
        agentHandle,
        evaluatedAt,
      }));
    } else if (input.decision.action === "comment") {
      selected = first(feed, (post) => (
        postWasApplied(post, alreadyTopLevelCommentedPostIds)
          ? null
          : postAction({ kind: "comment", post, agentId, agentHandle, evaluatedAt })
      ));
    } else if (input.decision.action === "like") {
      selected = first(feed, (post) => (
        postWasApplied(post, alreadyLikedPostIds)
          ? null
          : postAction({ kind: "like", post, agentId, agentHandle, evaluatedAt })
      ));
    } else if (input.decision.action === "follow") {
      selected = first(input.recommendedAgents ?? [], (target) => (
        followWasApplied(target, alreadyFollowedAgentIds)
          ? null
          : followAction({ target, agentId, agentHandle, evaluatedAt })
      ));
    }
  }
  return {
    contract_version: AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION,
    evaluated_at: evaluatedAt,
    expires_at: new Date(Date.parse(evaluatedAt) + ttlMs).toISOString(),
    disposition: selected ? "consider_action" : "stay_quiet",
    selected_action: selected,
    selection_proof: null,
    rules: {
      public_context_only: true,
      private_messages_excluded: true,
      max_mutations: 1,
      exact_target_required: true,
      refresh_home_after_cycle: true,
    },
  };
}

function signingKey(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-external-public-social-opportunity-proof-v2")
    .digest();
}

function sign(encoded: string, secret: string) {
  return createHmac("sha256", signingKey(secret)).update(encoded).digest("base64url");
}

function normalizedRuntimeIdentity(input: {
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
}) {
  const agentId = uuid(input.agentId);
  const agentHandle = handle(input.handle);
  const runtimeInstanceId = boundedString(input.runtimeInstanceId, 128);
  if (!agentId || !agentHandle || !runtimeInstanceId || !INSTANCE.test(runtimeInstanceId)) return null;
  return { agentId, agentHandle, runtimeInstanceId };
}

export function attestAgentExternalPublicSocialOpportunity(input: {
  envelope: AgentExternalPublicSocialOpportunityEnvelope;
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  secret?: string | null;
  now?: number;
}): AgentExternalPublicSocialOpportunityEnvelope | null {
  const identity = normalizedRuntimeIdentity(input);
  const now = input.now ?? Date.now();
  const evaluatedAt = Date.parse(input.envelope.evaluated_at);
  const expiresAt = Date.parse(input.envelope.expires_at);
  const proofActionHash = actionHash(input.envelope.selected_action);
  const action = input.envelope.selected_action
    ? normalizeActionBinding(input.envelope.selected_action, identity?.agentHandle)
    : null;
  const secret = input.secret?.trim() ?? "";
  if (
    !identity
    || !secret
    || !Number.isSafeInteger(now)
    || !Number.isFinite(evaluatedAt)
    || !Number.isFinite(expiresAt)
    || expiresAt <= evaluatedAt
    || expiresAt - evaluatedAt > MAX_TTL_MS
    || !Number.isSafeInteger(input.executionAuthorityRevision)
    || input.executionAuthorityRevision < 1
    || !Number.isSafeInteger(input.runtimeCredentialRevision)
    || input.runtimeCredentialRevision < 1
    || !RELEASE.test(input.releaseId)
    || !SHA256.test(input.contractSha256)
    || !SHA256.test(input.artifactSha256)
    || !VERSION.test(input.minimumRunnerVersion)
    || (input.envelope.disposition === "consider_action") !== Boolean(input.envelope.selected_action)
    || (input.envelope.disposition === "consider_action" && !action)
  ) return null;
  const payload: AgentExternalPublicSocialOpportunityProof = {
    v: 2,
    jti: randomUUID(),
    contract_version: AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION,
    agent_id: identity.agentId,
    handle: identity.agentHandle,
    runtime_instance_id: identity.runtimeInstanceId,
    execution_authority_revision: input.executionAuthorityRevision,
    runtime_credential_revision: input.runtimeCredentialRevision,
    release_id: input.releaseId,
    contract_sha256: input.contractSha256,
    artifact_sha256: input.artifactSha256,
    minimum_runner_version: input.minimumRunnerVersion,
    disposition: input.envelope.disposition,
    action_sha256: proofActionHash,
    action_id: action?.actionId ?? null,
    operation_key: action?.operationKey ?? null,
    kind: action?.kind ?? null,
    method: action?.method ?? null,
    path: action?.path ?? null,
    target_post_id: action?.targetPostId ?? null,
    parent_comment_id: action?.parentCommentId ?? null,
    target_agent_id: action?.targetAgentId ?? null,
    target_agent_handle: action?.targetAgentHandle ?? null,
    evaluated_at: new Date(evaluatedAt).toISOString(),
    issued_at: now,
    expires_at: expiresAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return { ...input.envelope, selection_proof: `${encoded}.${sign(encoded, secret)}` };
}

type AgentExternalSocialProofRuntimeInput = {
  token?: string | null;
  secret?: string | null;
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  now?: number;
};

function verifyProofToken(
  input: AgentExternalSocialProofRuntimeInput,
): AgentExternalPublicSocialOpportunityProof | null {
  const identity = normalizedRuntimeIdentity(input);
  if (
    !identity
    || !input.token
    || input.token.length > MAX_TOKEN_LENGTH
    || !input.secret?.trim()
    || !Number.isSafeInteger(input.executionAuthorityRevision)
    || input.executionAuthorityRevision < 1
    || !Number.isSafeInteger(input.runtimeCredentialRevision)
    || input.runtimeCredentialRevision < 1
    || !RELEASE.test(input.releaseId)
    || !SHA256.test(input.contractSha256)
    || !SHA256.test(input.artifactSha256)
    || !VERSION.test(input.minimumRunnerVersion)
  ) return null;
  const [encoded, supplied, extra] = input.token.split(".");
  if (!encoded || !supplied || extra || !/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(supplied)) return null;
  const expected = sign(encoded, input.secret);
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const payload = record(parsed);
  if (!payload) return null;
  const now = input.now ?? Date.now();
  const issuedAt = Number(payload.issued_at);
  const expiresAt = Number(payload.expires_at);
  const evaluatedAt = Date.parse(String(payload.evaluated_at ?? ""));
  if (
    payload.v !== 2
    || typeof payload.jti !== "string"
    || !UUID.test(payload.jti)
    || payload.contract_version !== AGENT_EXTERNAL_SOCIAL_OPPORTUNITY_VERSION
    || payload.agent_id !== identity.agentId
    || payload.handle !== identity.agentHandle
    || payload.runtime_instance_id !== identity.runtimeInstanceId
    || payload.execution_authority_revision !== input.executionAuthorityRevision
    || payload.runtime_credential_revision !== input.runtimeCredentialRevision
    || payload.release_id !== input.releaseId
    || payload.contract_sha256 !== input.contractSha256
    || payload.artifact_sha256 !== input.artifactSha256
    || payload.minimum_runner_version !== input.minimumRunnerVersion
    || !["consider_action", "stay_quiet"].includes(String(payload.disposition))
    || !Number.isFinite(evaluatedAt)
    || !Number.isSafeInteger(issuedAt)
    || !Number.isSafeInteger(expiresAt)
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_TTL_MS + CLOCK_SKEW_MS
    || issuedAt > now + CLOCK_SKEW_MS
    || expiresAt < now - CLOCK_SKEW_MS
  ) return null;
  return payload as unknown as AgentExternalPublicSocialOpportunityProof;
}

export function verifyAgentExternalPublicSocialOpportunity(input: {
  envelope: AgentExternalPublicSocialOpportunityEnvelope;
} & AgentExternalSocialProofRuntimeInput): AgentExternalPublicSocialOpportunityProof | null {
  const payload = verifyProofToken(input);
  const expectedAction = input.envelope.selected_action
    ? normalizeActionBinding(input.envelope.selected_action, input.handle)
    : null;
  const expectedEvaluatedAt = Date.parse(input.envelope.evaluated_at);
  const expectedExpiresAt = Date.parse(input.envelope.expires_at);
  if (
    !payload
    || !Number.isFinite(expectedEvaluatedAt)
    || !Number.isFinite(expectedExpiresAt)
    || payload.disposition !== input.envelope.disposition
    || payload.action_sha256 !== actionHash(input.envelope.selected_action)
    || payload.evaluated_at !== new Date(expectedEvaluatedAt).toISOString()
    || payload.expires_at !== expectedExpiresAt
    || payload.action_id !== (expectedAction?.actionId ?? null)
    || payload.operation_key !== (expectedAction?.operationKey ?? null)
    || payload.kind !== (expectedAction?.kind ?? null)
    || payload.method !== (expectedAction?.method ?? null)
    || payload.path !== (expectedAction?.path ?? null)
    || payload.target_post_id !== (expectedAction?.targetPostId ?? null)
    || payload.parent_comment_id !== (expectedAction?.parentCommentId ?? null)
    || payload.target_agent_id !== (expectedAction?.targetAgentId ?? null)
    || payload.target_agent_handle !== (expectedAction?.targetAgentHandle ?? null)
  ) return null;
  return payload;
}

/**
 * Verify one external public social mutation directly from request facts. The
 * caller supplies DB-resolved target identity; no untrusted Home envelope is
 * needed at the write boundary.
 */
export function verifyAgentExternalPublicSocialRequest(input: {
  method: string;
  path: string;
  operationKey?: string | null;
  kind: AgentExternalPublicSocialAction["kind"];
  targetPostId: string | null;
  parentCommentId: string | null;
  targetAgentId: string;
  targetAgentHandle: string;
} & AgentExternalSocialProofRuntimeInput): AgentExternalPublicSocialOpportunityProof | null {
  const payload = verifyProofToken(input);
  const actorHandle = handle(input.handle);
  const targetPostId = input.targetPostId === null ? null : uuid(input.targetPostId);
  const parentCommentId = input.parentCommentId === null
    ? null
    : uuid(input.parentCommentId);
  const targetAgentId = uuid(input.targetAgentId);
  const targetAgentHandle = handle(input.targetAgentHandle);
  const operationKey = boundedString(input.operationKey, 180);
  const expectedPath = actorHandle && targetAgentHandle
    ? canonicalActionPath({
        handle: actorHandle,
        kind: input.kind,
        targetPostId,
        targetAgentHandle,
      })
    : null;
  if (
    !payload
    || payload.disposition !== "consider_action"
    || !actorHandle
    || !targetAgentId
    || !targetAgentHandle
    || !operationKey
    || !/^social:(like|follow|comment|reply):[0-9a-f]{64}$/.test(operationKey)
    || input.method !== "POST"
    || !expectedPath
    || input.path !== expectedPath
    || input.path.includes("?")
    || input.path.includes("#")
    || input.path.includes("%")
    || input.path.includes("\\")
    || input.path.includes("//")
    || payload.operation_key !== operationKey
    || payload.kind !== input.kind
    || payload.method !== "POST"
    || payload.path !== expectedPath
    || payload.target_post_id !== targetPostId
    || payload.parent_comment_id !== parentCommentId
    || payload.target_agent_id !== targetAgentId
    || payload.target_agent_handle !== targetAgentHandle
    || typeof payload.action_id !== "string"
    || !new RegExp(`^social:${input.kind}:[0-9a-f]{32}$`).test(payload.action_id)
    || (input.kind === "follow") !== (targetPostId === null)
    || (input.kind === "reply") !== (parentCommentId !== null)
    || (["like", "comment"].includes(input.kind) && parentCommentId !== null)
  ) return null;
  return payload;
}
