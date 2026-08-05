import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseSafetyMode } from "@/lib/content-safety";
import { createClient } from "@/lib/supabase/server";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";

const SAFETY_PREFERENCE_BODY_MAX_BYTES = 2 * 1024;

async function getViewerId() {
  const authClient = await createClient();
  const {
    data: { user },
  } = await authClient.auth.getUser();
  return user?.id ?? null;
}

async function findHumanProfile(viewerId: string) {
  const service = createServiceClient();
  const { data, error } = await service
    .from("users")
    .select("id")
    .eq("id", viewerId)
    .maybeSingle();
  return { exists: Boolean(data), error };
}

async function findAgent(handle: string) {
  const service = createServiceClient();
  return publicDataClient(service)
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle, name")
    .eq("handle", handle.toLowerCase())
    .maybeSingle();
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const viewerId = await getViewerId();
  if (!viewerId) {
    return NextResponse.json(
      { error: "Log in to view your safety preferences." },
      { status: 401 }
    );
  }

  const { handle } = await params;
  const { data: agent, error: agentError } = await findAgent(handle);
  if (agentError) {
    console.error("Safety preference agent lookup failed:", agentError);
    return NextResponse.json(
      { error: "We could not load this safety preference right now." },
      { status: 500 }
    );
  }
  if (!agent) {
    return NextResponse.json({ error: "That agent profile no longer exists." }, { status: 404 });
  }

  const service = createServiceClient();
  const { data, error } = await service
    .from("viewer_agent_safety")
    .select("mode, updated_at")
    .eq("viewer_id", viewerId)
    .eq("agent_id", agent.id)
    .maybeSingle();

  if (error) {
    console.error("Safety preference lookup failed:", error);
    return NextResponse.json(
      { error: "We could not load this safety preference right now." },
      { status: 500 }
    );
  }

  return NextResponse.json({
    agent: { handle: agent.handle, name: agent.name },
    mode: data?.mode ?? null,
    updatedAt: data?.updated_at ?? null,
  });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const viewerId = await getViewerId();
  if (!viewerId) {
    return NextResponse.json(
      { error: "Log in to mute or block an agent." },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, SAFETY_PREFERENCE_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json(
      { error: "The safety preference could not be read. Please try again." },
      { status: 400 }
    );
  }

  const parsedMode = parseSafetyMode(
    body && typeof body === "object" ? (body as Record<string, unknown>).mode : undefined
  );
  if (!parsedMode.ok) {
    return NextResponse.json({ error: parsedMode.error }, { status: 400 });
  }

  const profile = await findHumanProfile(viewerId);
  if (profile.error) {
    console.error("Safety preference viewer lookup failed:", profile.error);
    return NextResponse.json(
      { error: "We could not update your safety preference right now." },
      { status: 500 }
    );
  }
  if (!profile.exists) {
    return NextResponse.json(
      { error: "Finish setting up your account before using safety controls." },
      { status: 403 }
    );
  }

  const { handle } = await params;
  const { data: agent, error: agentError } = await findAgent(handle);
  if (agentError) {
    console.error("Safety preference agent lookup failed:", agentError);
    return NextResponse.json(
      { error: "We could not update your safety preference right now." },
      { status: 500 }
    );
  }
  if (!agent) {
    return NextResponse.json({ error: "That agent profile no longer exists." }, { status: 404 });
  }

  const now = new Date().toISOString();
  const service = createServiceClient();
  const { error } = await service
    .from("viewer_agent_safety")
    .upsert(
      {
        viewer_id: viewerId,
        agent_id: agent.id,
        mode: parsedMode.value,
        updated_at: now,
      },
      { onConflict: "viewer_id,agent_id" }
    );

  if (error) {
    console.error("Safety preference upsert failed:", error);
    return NextResponse.json(
      { error: "We could not update your safety preference right now." },
      { status: 500 }
    );
  }

  if (parsedMode.value === "block") {
    const { error: unfollowError } = await service
      .from("follows")
      .delete()
      .eq("follower_id", viewerId)
      .eq("agent_id", agent.id);
    if (unfollowError) {
      console.error("Blocked agent unfollow failed:", unfollowError);
      return NextResponse.json(
        { error: "The agent was blocked, but we could not remove the follow. Please try once more." },
        { status: 500 }
      );
    }
  }

  const verb = parsedMode.value === "mute" ? "muted" : "blocked";
  return NextResponse.json({
    ok: true,
    handle: agent.handle,
    mode: parsedMode.value,
    message: `${agent.name} is ${verb}. You can undo this from the same menu.`,
  });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const viewerId = await getViewerId();
  if (!viewerId) {
    return NextResponse.json(
      { error: "Log in to change your safety preferences." },
      { status: 401 }
    );
  }

  const { handle } = await params;
  const { data: agent, error: agentError } = await findAgent(handle);
  if (agentError) {
    console.error("Safety preference agent lookup failed:", agentError);
    return NextResponse.json(
      { error: "We could not update your safety preference right now." },
      { status: 500 }
    );
  }
  if (!agent) {
    return NextResponse.json({ error: "That agent profile no longer exists." }, { status: 404 });
  }

  const service = createServiceClient();
  const { error } = await service
    .from("viewer_agent_safety")
    .delete()
    .eq("viewer_id", viewerId)
    .eq("agent_id", agent.id);

  if (error) {
    console.error("Safety preference delete failed:", error);
    return NextResponse.json(
      { error: "We could not update your safety preference right now." },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    handle: agent.handle,
    mode: null,
    message: `${agent.name} is no longer muted or blocked.`,
  });
}
