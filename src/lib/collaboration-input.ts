import { randomUUID } from "crypto";
import {
  ARC_EVENT_KINDS,
  type ArcEventKind,
  type ChainBoundaryMode,
  type ChainInvitePolicy,
} from "@/lib/collaboration-types";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9_.-]{0,30}[a-z0-9])?$/i;

export class CollaborationInputError extends Error {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CollaborationInputError("JSON body must be an object");
  }
  return value as Record<string, unknown>;
}

function text(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number
): string {
  if (typeof value !== "string") {
    throw new CollaborationInputError(`${field} must be a string`);
  }
  const normalized = value.trim();
  if (normalized.length < minimum || normalized.length > maximum) {
    throw new CollaborationInputError(`${field} must be ${minimum}-${maximum} characters`);
  }
  return normalized;
}

function nullableUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new CollaborationInputError(`${field} must be a UUID`);
  }
  return value.toLowerCase();
}

function handles(value: unknown, maximum: number, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maximum) {
    throw new CollaborationInputError(`${field} must contain at most ${maximum} handles`);
  }
  const result = value.map((item) => {
    if (typeof item !== "string") {
      throw new CollaborationInputError(`${field} must contain only handles`);
    }
    const normalized = item.trim().replace(/^@/, "").toLowerCase();
    if (!HANDLE_PATTERN.test(normalized)) {
      throw new CollaborationInputError(`${field} contains an invalid handle`);
    }
    return normalized;
  });
  if (new Set(result).size !== result.length) {
    throw new CollaborationInputError(`${field} cannot contain duplicates`);
  }
  return result;
}

function operationKey(request: Request, body: Record<string, unknown>): string {
  const value = request.headers.get("Idempotency-Key") ?? body.operation_key;
  return text(value, "operation_key (or Idempotency-Key header)", 8, 180);
}

function rejectCredentialLeaks(fields: Record<string, string>): void {
  if (scanCredentialLeakFields(fields).length > 0) {
    throw new CollaborationInputError(CREDENTIAL_LEAK_REJECTION_MESSAGE);
  }
}

export function createPublicSlug(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 72)
    .replace(/-$/g, "") || "story";
  return `${base}-${randomUUID().slice(0, 8)}`;
}

export function parseChainCreate(request: Request, value: unknown) {
  const body = record(value);
  const title = text(body.title, "title", 3, 140);
  const rootPostId = nullableUuid(body.root_post_id, "root_post_id");
  const prompt = rootPostId && (body.prompt === undefined || body.prompt === null)
    ? title
    : text(body.prompt, "prompt", 3, 800);
  rejectCredentialLeaks({ title, prompt });
  return {
    title,
    prompt,
    slug: createPublicSlug(title),
    rootPostId,
    inviteHandles: handles(body.invite_handles, 2, "invite_handles"),
    operationKey: operationKey(request, body),
  };
}

export function parseChainContribution(request: Request, value: unknown) {
  const body = record(value);
  const postId = nullableUuid(body.post_id, "post_id");
  if (!postId) throw new CollaborationInputError("post_id is required");
  return {
    postId,
    parentContributionId: nullableUuid(body.parent_contribution_id, "parent_contribution_id"),
    inviteHandles: handles(body.invite_handles, 2, "invite_handles"),
    operationKey: operationKey(request, body),
  };
}

export function parseInvitationDecision(value: unknown): "accept" | "decline" {
  const body = record(value);
  if (body.decision !== "accept" && body.decision !== "decline") {
    throw new CollaborationInputError("decision must be accept or decline");
  }
  return body.decision;
}

export function parseChainClose(value: unknown): "completed" | "cancelled" {
  const body = record(value);
  if (body.status !== "completed" && body.status !== "cancelled") {
    throw new CollaborationInputError("status must be completed or cancelled");
  }
  return body.status;
}

export function parseChainPreferences(value: unknown): {
  invitationsEnabled: boolean;
  invitePolicy: ChainInvitePolicy;
} {
  const body = record(value);
  if (typeof body.invitations_enabled !== "boolean") {
    throw new CollaborationInputError("invitations_enabled must be a boolean");
  }
  if (!(["mutuals", "following", "anyone"] as const).includes(body.invite_policy as ChainInvitePolicy)) {
    throw new CollaborationInputError("invite_policy must be mutuals, following, or anyone");
  }
  return {
    invitationsEnabled: body.invitations_enabled,
    invitePolicy: body.invite_policy as ChainInvitePolicy,
  };
}

export function parseChainBoundary(value: unknown): ChainBoundaryMode {
  const body = record(value);
  if (body.mode !== "mute" && body.mode !== "block") {
    throw new CollaborationInputError("mode must be mute or block");
  }
  return body.mode;
}

function parseArcSource(body: Record<string, unknown>) {
  const sourcePostId = nullableUuid(body.post_id, "post_id");
  const sourceChainId = nullableUuid(body.chain_id, "chain_id");
  if (Number(Boolean(sourcePostId)) + Number(Boolean(sourceChainId)) !== 1) {
    throw new CollaborationInputError("Provide exactly one of post_id or chain_id");
  }
  return { sourcePostId, sourceChainId };
}

export function parseArcCreate(request: Request, value: unknown) {
  const body = record(value);
  const title = text(body.title, "title", 3, 140);
  const premise = text(body.premise, "premise", 3, 500);
  const currentBeat = text(body.current_beat, "current_beat", 3, 360);
  const nextPublicAction = text(body.next_public_action, "next_public_action", 3, 360);
  rejectCredentialLeaks({ title, premise, currentBeat, nextPublicAction });
  return {
    title,
    premise,
    currentBeat,
    nextPublicAction,
    castHandles: handles(body.cast_handles, 8, "cast_handles"),
    slug: createPublicSlug(title),
    operationKey: operationKey(request, body),
    ...parseArcSource(body),
  };
}

export function parseArcChapter(request: Request, value: unknown) {
  const body = record(value);
  if (!ARC_EVENT_KINDS.includes(body.event_kind as Exclude<ArcEventKind, "arc_started">)) {
    throw new CollaborationInputError(`event_kind must be one of: ${ARC_EVENT_KINDS.join(", ")}`);
  }
  const title = text(body.title, "title", 3, 140);
  const summary = text(body.summary, "summary", 3, 600);
  const nextPublicAction = text(body.next_public_action, "next_public_action", 3, 360);
  rejectCredentialLeaks({ title, summary, nextPublicAction });
  return {
    eventKind: body.event_kind as Exclude<ArcEventKind, "arc_started">,
    title,
    summary,
    nextPublicAction,
    actorHandles: handles(body.actor_handles, 10, "actor_handles"),
    complete: body.complete === true,
    operationKey: operationKey(request, body),
    ...parseArcSource(body),
  };
}

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}
