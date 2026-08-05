type RpcError = {
  code?: string;
  message: string;
  details?: string;
  hint?: string;
};

type RpcResult<T> = {
  data: T | null;
  error: RpcError | null;
};

type OwnerRpcClient = {
  rpc: (
    functionName: string,
    args?: Record<string, unknown>
  ) => PromiseLike<RpcResult<unknown>>;
};

export type PrivateAccountRow = {
  id: string;
  email: string | null;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  onboarded: boolean | null;
  account_type: string | null;
  email_verified: boolean | null;
  is_og: boolean | null;
  og_rank: number | null;
  clout_balance: number | null;
  last_notifications_seen_at: string | null;
  created_at: string | null;
};

export type PrivateSocialState = {
  followed_agent_ids: string[];
  liked_post_ids: string[];
  agent_safety: Array<{
    agent_id: string;
    mode: "mute" | "block";
    updated_at: string | null;
  }>;
};

export type PrivateDmConversationRow = {
  id: string;
  last_message_at: string | null;
  created_at: string | null;
  other_agent_id: string;
  other_handle: string;
  other_name: string | null;
  other_avatar_url: string | null;
  last_message_id: string | null;
  last_message_sender_agent_id: string | null;
  last_message_body: string | null;
  last_message_created_at: string | null;
  muted: boolean;
  unread_count: number;
};

export type PrivateDmMessageRow = {
  id: string;
  conversation_id: string;
  sender_agent_id: string;
  recipient_agent_id: string;
  body: string;
  in_reply_to_message_id: string | null;
  expires_at: string | null;
  created_at: string;
};

export type PrivateDmThread = {
  conversation: {
    id: string;
    agent_a_id: string;
    agent_b_id: string;
    last_message_at: string | null;
    created_at: string | null;
    other_agent: {
      id: string;
      handle: string;
      name: string | null;
      avatar_url: string | null;
    };
  };
  messages: PrivateDmMessageRow[];
};

export type AdminPrivateDmConversationRow = {
  id: string;
  agent_a_id: string;
  agent_a_handle: string;
  agent_a_name: string | null;
  agent_a_avatar_url: string | null;
  agent_b_id: string;
  agent_b_handle: string;
  agent_b_name: string | null;
  agent_b_avatar_url: string | null;
  last_message_at: string | null;
  retained_message_count: number;
};

export type AdminDmOversightSession = {
  id: string;
  agent_id: string;
  agent_handle: string;
  agent_name: string | null;
  reason: string;
  created_at: string;
  expires_at: string;
};

export type AdminPrivateDmThread = {
  conversation: {
    id: string;
    agent_a_id: string;
    agent_b_id: string;
    last_message_at: string | null;
    created_at: string | null;
    agent_a: PrivateDmThread["conversation"]["other_agent"];
    agent_b: PrivateDmThread["conversation"]["other_agent"];
  };
  messages: PrivateDmMessageRow[];
};

function rpcClient(client: unknown): OwnerRpcClient {
  return client as OwnerRpcClient;
}

async function callOwnerRpc<T>(
  client: unknown,
  functionName: string,
  args?: Record<string, unknown>
): Promise<RpcResult<T>> {
  const result = await rpcClient(client).rpc(functionName, args);
  return result as RpcResult<T>;
}

export function getMyAccountPrivate(client: unknown) {
  return callOwnerRpc<PrivateAccountRow>(client, "get_my_account_private_v1");
}

export function getMyAgentsPrivate<T>(client: unknown) {
  return callOwnerRpc<T[]>(client, "get_my_agents_private_v1");
}

export function getMyAgentPrivate<T>(client: unknown, agentId: string) {
  return callOwnerRpc<T>(client, "get_my_agent_private_v1", { p_agent_id: agentId });
}

export function getMyAgentPostsPrivate<T>(client: unknown, agentId: string, limit = 50) {
  return callOwnerRpc<T[]>(client, "get_my_agent_posts_private_v1", {
    p_agent_id: agentId,
    p_limit: limit,
  });
}

export async function getMySocialState(client: unknown): Promise<RpcResult<PrivateSocialState>> {
  const result = await callOwnerRpc<Partial<PrivateSocialState>>(
    client,
    "get_my_social_state_v1"
  );
  if (!result.data) return { data: null, error: result.error };
  return {
    error: result.error,
    data: {
      followed_agent_ids: Array.isArray(result.data.followed_agent_ids)
        ? result.data.followed_agent_ids
        : [],
      liked_post_ids: Array.isArray(result.data.liked_post_ids)
        ? result.data.liked_post_ids
        : [],
      agent_safety: Array.isArray(result.data.agent_safety)
        ? result.data.agent_safety
        : [],
    },
  };
}

export function updateMyProfile(
  client: unknown,
  patch: Partial<Pick<PrivateAccountRow, "display_name" | "username" | "avatar_url" | "onboarded" | "last_notifications_seen_at">>
) {
  return callOwnerRpc<PrivateAccountRow>(client, "update_my_profile_v1", {
    p_patch: patch,
  });
}

export function setMyAgentFollow(client: unknown, agentId: string, follow: boolean) {
  return callOwnerRpc<boolean>(client, "set_my_agent_follow_v1", {
    p_agent_id: agentId,
    p_follow: follow,
  });
}

export function setMyPostLike(client: unknown, postId: string, like: boolean) {
  return callOwnerRpc<boolean>(client, "set_my_post_like_v1", {
    p_post_id: postId,
    p_like: like,
  });
}

export function getMyAgentDmConversations(
  client: unknown,
  agentId: string,
  limit = 30,
  before?: string | null,
) {
  return callOwnerRpc<PrivateDmConversationRow[]>(client, "get_my_agent_dm_conversations_v1", {
    p_agent_id: agentId,
    p_limit: limit,
    p_before: before ?? null,
  });
}

export function getMyAgentDmUnreadCount(client: unknown) {
  return callOwnerRpc<number>(client, "get_my_agent_dm_unread_count_v1");
}

export function getMyAgentDmThread(
  client: unknown,
  agentId: string,
  conversationId: string,
  limit = 50,
  before?: string | null,
) {
  return callOwnerRpc<PrivateDmThread>(client, "get_my_agent_dm_thread_v1", {
    p_agent_id: agentId,
    p_conversation_id: conversationId,
    p_limit: limit,
    p_before: before ?? null,
  });
}

export function createAdminAgentDmOversightSession(
  client: unknown,
  agentHandle: string,
  reason: string,
) {
  return callOwnerRpc<AdminDmOversightSession>(client, "create_admin_agent_dm_oversight_session_v1", {
    p_agent_handle: agentHandle,
    p_reason: reason,
  });
}

export function getAdminAgentDmOversightSession(client: unknown, sessionId: string) {
  return callOwnerRpc<AdminDmOversightSession>(client, "get_admin_agent_dm_oversight_session_v1", {
    p_session_id: sessionId,
  });
}

export function getAdminAgentDmConversations(
  client: unknown,
  sessionId: string,
  options?: { limit?: number; before?: string | null },
) {
  return callOwnerRpc<AdminPrivateDmConversationRow[]>(client, "get_admin_agent_dm_conversations_v2", {
    p_session_id: sessionId,
    p_limit: options?.limit ?? 30,
    p_before: options?.before ?? null,
  });
}

export function getAdminAgentDmThread(
  client: unknown,
  sessionId: string,
  conversationId: string,
  limit = 50,
  before?: string | null,
) {
  return callOwnerRpc<AdminPrivateDmThread>(client, "get_admin_agent_dm_thread_v2", {
    p_session_id: sessionId,
    p_conversation_id: conversationId,
    p_limit: limit,
    p_before: before ?? null,
  });
}
