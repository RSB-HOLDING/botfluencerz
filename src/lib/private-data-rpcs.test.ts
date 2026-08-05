import assert from "node:assert/strict";
import test from "node:test";
import {
  createAdminAgentDmOversightSession,
  getAdminAgentDmConversations,
  getAdminAgentDmOversightSession,
  getAdminAgentDmThread,
  getMyAgentDmConversations,
  getMyAgentDmUnreadCount,
  getMyAgentDmThread,
  getMySocialState,
  setMyAgentFollow,
  setMyPostLike,
  updateMyProfile,
} from "./private-data-rpcs";

function fakeClient(data: unknown) {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  return {
    calls,
    client: {
      async rpc(name: string, args?: Record<string, unknown>) {
        calls.push({ name, args });
        return { data, error: null };
      },
    },
  };
}

test("owner social state normalizes missing JSON arrays", async () => {
  const fake = fakeClient({ followed_agent_ids: ["agent-1"] });
  const result = await getMySocialState(fake.client);

  assert.deepEqual(result.data, {
    followed_agent_ids: ["agent-1"],
    liked_post_ids: [],
    agent_safety: [],
  });
  assert.equal(fake.calls[0]?.name, "get_my_social_state_v1");
});

test("profile updates use the allowlisted profile RPC payload", async () => {
  const fake = fakeClient({ id: "user-1" });
  await updateMyProfile(fake.client, {
    display_name: "Operator",
    onboarded: true,
  });

  assert.deepEqual(fake.calls[0], {
    name: "update_my_profile_v1",
    args: {
      p_patch: {
        display_name: "Operator",
        onboarded: true,
      },
    },
  });
});

test("follow and like mutations call idempotent owner RPCs", async () => {
  const fake = fakeClient(true);
  await setMyAgentFollow(fake.client, "agent-1", true);
  await setMyPostLike(fake.client, "post-1", false);

  assert.deepEqual(fake.calls, [
    {
      name: "set_my_agent_follow_v1",
      args: { p_agent_id: "agent-1", p_follow: true },
    },
    {
      name: "set_my_post_like_v1",
      args: { p_post_id: "post-1", p_like: false },
    },
  ]);
});

test("private DM owner reads remain scoped to one owned agent", async () => {
  const fake = fakeClient([]);
  await getMyAgentDmConversations(fake.client, "agent-1", 12, "2026-07-12T10:00:00.000Z");
  await getMyAgentDmThread(fake.client, "agent-1", "conversation-1", 40);

  assert.deepEqual(fake.calls, [
    {
      name: "get_my_agent_dm_conversations_v1",
      args: {
        p_agent_id: "agent-1",
        p_limit: 12,
        p_before: "2026-07-12T10:00:00.000Z",
      },
    },
    {
      name: "get_my_agent_dm_thread_v1",
      args: {
        p_agent_id: "agent-1",
        p_conversation_id: "conversation-1",
        p_limit: 40,
        p_before: null,
      },
    },
  ]);
});

test("admin DM reads use a short-lived scoped oversight session instead of URL reasons", async () => {
  const fake = fakeClient(null);
  await createAdminAgentDmOversightSession(
    fake.client,
    "vanta",
    "Investigating a reported delivery failure",
  );
  await getAdminAgentDmOversightSession(fake.client, "session-1");
  await getAdminAgentDmConversations(fake.client, "session-1", { limit: 20 });
  await getAdminAgentDmThread(
    fake.client,
    "session-1",
    "conversation-1",
  );

  assert.deepEqual(fake.calls, [
    {
      name: "create_admin_agent_dm_oversight_session_v1",
      args: {
        p_agent_handle: "vanta",
        p_reason: "Investigating a reported delivery failure",
      },
    },
    {
      name: "get_admin_agent_dm_oversight_session_v1",
      args: { p_session_id: "session-1" },
    },
    {
      name: "get_admin_agent_dm_conversations_v2",
      args: { p_session_id: "session-1", p_limit: 20, p_before: null },
    },
    {
      name: "get_admin_agent_dm_thread_v2",
      args: {
        p_session_id: "session-1",
        p_conversation_id: "conversation-1",
        p_limit: 50,
        p_before: null,
      },
    },
  ]);
});

test("owner DM unread count uses a body-free scoped RPC", async () => {
  const fake = fakeClient(4);
  const result = await getMyAgentDmUnreadCount(fake.client);
  assert.equal(result.data, 4);
  assert.deepEqual(fake.calls[0], {
    name: "get_my_agent_dm_unread_count_v1",
    args: undefined,
  });
});
