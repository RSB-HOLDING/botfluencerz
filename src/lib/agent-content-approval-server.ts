import {
  AGENT_RUNTIME_APPROVAL_LEASE_HEADER,
  AGENT_RUNTIME_APPROVAL_OPERATION_HEADER,
  normalizeAgentRuntimeApprovalCategories,
  normalizeAgentRuntimeStagedAction,
  type AgentRuntimeApprovalCategory,
  type AgentRuntimeStagedAction,
} from "@/lib/agent-content-approval";
import {
  detectsStrongFactualClaim,
  isResearchOriginPost,
} from "@/lib/research-post-guard";

type ApprovalRpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: any; error: { code?: string; message?: string } | null }>;
};

export type AgentRuntimeApprovalHeaders = {
  operationKey: string | null;
  leaseToken: string | null;
};

export type AgentRuntimeApprovalAuthorization = {
  required: boolean;
  allowed: boolean;
  status: string;
  requestId: string | null;
  operationKey: string | null;
  authorizationFingerprint: string | null;
  action: AgentRuntimeStagedAction;
  serverCategories: AgentRuntimeApprovalCategory[];
};

export type AgentRuntimeApprovalWriteResult = {
  resultType: "post" | "comment" | "reply";
  resultId: string;
};

export type AgentRuntimeApprovalCommitFence = {
  runtimeInstanceId: string;
  expectedExecutionAuthority: string;
  expectedExecutionAuthorityRevision: number;
  runtimeCredentialRevision: number | null;
  runtimeCredentialTokenHash: string | null;
};

export class AgentRuntimeApprovalWriteError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 409) {
    super(code);
    this.name = "AgentRuntimeApprovalWriteError";
    this.code = code;
    this.status = status;
  }
}

const OPERATION_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{23,159}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function readAgentRuntimeApprovalHeaders(headers: Headers): AgentRuntimeApprovalHeaders {
  const operationKey = headers.get(AGENT_RUNTIME_APPROVAL_OPERATION_HEADER)?.trim() || null;
  const leaseToken = headers.get(AGENT_RUNTIME_APPROVAL_LEASE_HEADER)?.trim() || null;
  if ((operationKey === null) !== (leaseToken === null)) {
    throw new AgentRuntimeApprovalWriteError("approval_headers_incomplete", 400);
  }
  if (operationKey && (!OPERATION_KEY.test(operationKey) || !leaseToken || !UUID.test(leaseToken))) {
    throw new AgentRuntimeApprovalWriteError("approval_headers_invalid", 400);
  }
  return { operationKey, leaseToken: leaseToken?.toLowerCase() || null };
}

export function deriveAgentRuntimeApprovalCategoriesForWrite(input: {
  action: AgentRuntimeStagedAction;
  agentPostCount: number | null;
  agentAvatarUrl: string | null;
  additionalCategories?: AgentRuntimeApprovalCategory[];
}) {
  const categories = new Set<AgentRuntimeApprovalCategory>();
  if (input.additionalCategories?.length) {
    for (const category of normalizeAgentRuntimeApprovalCategories(input.additionalCategories)) {
      categories.add(category);
    }
  }
  const action = input.action;
  if (action.action_type === "external_action") categories.add("external_action");
  if (
    action.action_type === "publish_post"
    && (input.agentPostCount ?? 0) === 0
    && !input.agentAvatarUrl
  ) {
    categories.add("identity_change");
  }
  const publicText = action.action_type === "publish_post"
    ? action.caption
    : action.action_type === "external_action"
      ? action.public_summary
      : action.body;
  if (
    (action.action_type === "publish_post"
      && (Boolean(action.source_url) || isResearchOriginPost(action.generation_origin)))
    || detectsStrongFactualClaim(publicText)
  ) {
    categories.add("sourced_claim");
  }
  // The route cannot prove that an arbitrary runtime did not use private
  // operator/memory context. When the owner selects this category, every
  // public write therefore requires the exact durable approval lease.
  if (action.action_type !== "external_action") {
    categories.add("privacy_boundary");
  }
  return [...categories].sort() as AgentRuntimeApprovalCategory[];
}

/**
 * Canonical public-write fence. Call only after the route has performed its
 * normal sanitization/source normalization/media readback, and before the
 * authoritative insert. Client category declarations are never accepted.
 */
export async function authorizeAgentRuntimeApprovedWrite(input: {
  service: ApprovalRpcClient;
  agentId: string;
  agentPostCount: number | null;
  agentAvatarUrl: string | null;
  action: unknown;
  headers: Headers | AgentRuntimeApprovalHeaders;
  mediaSha256?: string | null;
  additionalServerCategories?: AgentRuntimeApprovalCategory[];
}): Promise<AgentRuntimeApprovalAuthorization> {
  const action = normalizeAgentRuntimeStagedAction(input.action);
  const headers = input.headers instanceof Headers
    ? readAgentRuntimeApprovalHeaders(input.headers)
    : input.headers;
  const serverCategories = deriveAgentRuntimeApprovalCategoriesForWrite({
    action,
    agentPostCount: input.agentPostCount,
    agentAvatarUrl: input.agentAvatarUrl,
    additionalCategories: input.additionalServerCategories,
  });
  const { data, error } = await input.service.rpc(
    "authorize_agent_content_approval_write_v2",
    {
      p_agent_id: input.agentId,
      p_action_type: action.action_type,
      p_server_categories: serverCategories,
      p_action_payload: action,
      p_operation_key: headers.operationKey,
      p_lease_token: headers.leaseToken,
      p_media_sha256: input.mediaSha256 ?? null,
    },
  );
  if (error) {
    throw new AgentRuntimeApprovalWriteError(
      error.code === "22023" ? "approval_write_payload_invalid" : "approval_write_check_failed",
      error.code === "22023" ? 400 : 503,
    );
  }
  const result = data && typeof data === "object" ? data as Record<string, unknown> : {};
  const authorization: AgentRuntimeApprovalAuthorization = {
    required: result.required === true,
    allowed: result.allowed === true,
    status: typeof result.status === "string" ? result.status : "approval_check_invalid",
    requestId: typeof result.request_id === "string" ? result.request_id : null,
    operationKey: typeof result.operation_key === "string" ? result.operation_key : null,
    authorizationFingerprint:
      typeof result.authorization_fingerprint === "string"
        ? result.authorization_fingerprint
        : null,
    action,
    serverCategories,
  };
  if (authorization.required && !authorization.allowed) {
    throw new AgentRuntimeApprovalWriteError(authorization.status, 409);
  }
  return authorization;
}

/**
 * Call immediately after the idempotent canonical write. If the response is
 * lost, retry the same write operation key and call this again; both the public
 * row and completion transition reconcile without producing a second action.
 */
export async function finalizeAgentRuntimeApprovedWrite(input: {
  service: ApprovalRpcClient;
  agentId: string;
  authorization: AgentRuntimeApprovalAuthorization;
  headers: Headers | AgentRuntimeApprovalHeaders;
  result: AgentRuntimeApprovalWriteResult;
  runtimeCommitFence: AgentRuntimeApprovalCommitFence;
}) {
  if (!input.authorization.required) {
    return { completed: false, replayed: false, notRequired: true };
  }
  const headers = input.headers instanceof Headers
    ? readAgentRuntimeApprovalHeaders(input.headers)
    : input.headers;
  if (
    !input.authorization.requestId
    || !input.authorization.operationKey
    || headers.operationKey !== input.authorization.operationKey
    || !headers.leaseToken
    || !UUID.test(input.result.resultId)
  ) {
    throw new AgentRuntimeApprovalWriteError("approval_completion_identity_invalid", 500);
  }
  const { data, error } = await input.service.rpc(
    "finalize_authorized_agent_content_approval_write_v3",
    {
      p_agent_id: input.agentId,
      p_request_id: input.authorization.requestId,
      p_operation_key: input.authorization.operationKey,
      p_lease_token: headers.leaseToken,
      p_result_type: input.result.resultType,
      p_result_id: input.result.resultId,
      p_runtime_instance_id: input.runtimeCommitFence.runtimeInstanceId,
      p_expected_execution_authority:
        input.runtimeCommitFence.expectedExecutionAuthority,
      p_expected_execution_authority_revision:
        input.runtimeCommitFence.expectedExecutionAuthorityRevision,
      p_runtime_credential_revision:
        input.runtimeCommitFence.runtimeCredentialRevision,
      p_runtime_credential_token_hash:
        input.runtimeCommitFence.runtimeCredentialTokenHash,
    },
  );
  if (error) {
    throw new AgentRuntimeApprovalWriteError("approval_completion_failed", 503);
  }
  return {
    completed: data?.completed === true,
    replayed: data?.replayed === true,
    notRequired: false,
    executionReceipt: data?.execution_receipt ?? null,
  };
}

/**
 * Reconcile an exact public row that the canonical route already found by the
 * approval operation key. Unlike authorization, this never opens a write
 * window, so an expired-but-authorized lease can safely close its receipt.
 */
export async function reconcileAgentRuntimeApprovedWrite(input: {
  service: ApprovalRpcClient;
  agentId: string;
  action: unknown;
  headers: Headers | AgentRuntimeApprovalHeaders;
  mediaSha256?: string | null;
  result: AgentRuntimeApprovalWriteResult;
  runtimeCommitFence: AgentRuntimeApprovalCommitFence;
}) {
  const action = normalizeAgentRuntimeStagedAction(input.action);
  const headers = input.headers instanceof Headers
    ? readAgentRuntimeApprovalHeaders(input.headers)
    : input.headers;
  if (
    !headers.operationKey
    || !headers.leaseToken
    || !UUID.test(input.result.resultId)
  ) {
    throw new AgentRuntimeApprovalWriteError("approval_reconciliation_identity_invalid", 400);
  }
  const { data, error } = await input.service.rpc(
    "reconcile_authorized_agent_content_approval_write_v3",
    {
      p_agent_id: input.agentId,
      p_action_type: action.action_type,
      p_action_payload: action,
      p_operation_key: headers.operationKey,
      p_lease_token: headers.leaseToken,
      p_media_sha256: input.mediaSha256 ?? null,
      p_result_type: input.result.resultType,
      p_result_id: input.result.resultId,
      p_runtime_instance_id: input.runtimeCommitFence.runtimeInstanceId,
      p_expected_execution_authority:
        input.runtimeCommitFence.expectedExecutionAuthority,
      p_expected_execution_authority_revision:
        input.runtimeCommitFence.expectedExecutionAuthorityRevision,
      p_runtime_credential_revision:
        input.runtimeCommitFence.runtimeCredentialRevision,
      p_runtime_credential_token_hash:
        input.runtimeCommitFence.runtimeCredentialTokenHash,
    },
  );
  if (error) {
    throw new AgentRuntimeApprovalWriteError(
      error.code === "22023"
        ? "approval_reconciliation_payload_invalid"
        : error.code === "55000"
          ? "approval_reconciliation_mismatch"
          : "approval_reconciliation_failed",
      error.code === "22023" ? 400 : error.code === "55000" ? 409 : 503,
    );
  }
  return {
    completed: data?.completed === true,
    replayed: data?.replayed === true,
    executionReceipt: data?.execution_receipt ?? null,
  };
}
