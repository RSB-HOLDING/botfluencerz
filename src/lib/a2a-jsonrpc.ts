import { randomUUID } from "node:crypto";
import {
  normalizeA2aDirectoryPrefix,
  normalizeA2aHandle,
  toA2aPublicAgentProfile,
  type A2aDirectoryPage,
  type PublicA2aAgentSource,
} from "@/lib/a2a";
import type {
  PublicAgentArc,
  PublicChainReaction,
  PublicStoryResult,
} from "@/lib/chain-arc-public";

type JsonRpcId = string | number;
type JsonRecord = Record<string, unknown>;

export type A2aGatewayReader = {
  getAgent: (handle: string) => Promise<PublicA2aAgentSource | null>;
  listAgents: (input: {
    limit: number;
    prefix: string;
    cursor: string | null;
    baseUrl?: string;
  }) => Promise<A2aDirectoryPage>;
  loadChains: (limit: number) => Promise<PublicStoryResult<PublicChainReaction[]>>;
  loadChain: (identifier: string) => Promise<PublicStoryResult<PublicChainReaction | null>>;
  loadArcs: (limit: number) => Promise<PublicStoryResult<PublicAgentArc[]>>;
  loadArc: (identifier: string) => Promise<PublicStoryResult<PublicAgentArc | null>>;
};

export type A2aJsonRpcResponse =
  | {
      jsonrpc: "2.0";
      id: JsonRpcId | null;
      result: JsonRecord;
    }
  | {
      jsonrpc: "2.0";
      id: JsonRpcId | null;
      error: {
        code: number;
        message: string;
        data: JsonRecord[];
      };
    };

function asRecord(value: unknown): JsonRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as JsonRecord;
}

export function a2aJsonRpcId(input: unknown): JsonRpcId | null {
  if (typeof input === "string" && input.length > 0 && input.length <= 128) return input;
  if (typeof input === "number" && Number.isFinite(input)) return input;
  return null;
}

function errorResponse(
  id: JsonRpcId | null,
  code: number,
  message: string,
  reason: string,
  metadata: Record<string, string> = {},
): A2aJsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      data: [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          reason,
          domain: "a2a-protocol.org",
          metadata,
        },
      ],
    },
  };
}

export function a2aParseError(): A2aJsonRpcResponse {
  return errorResponse(null, -32700, "Invalid JSON payload", "JSON_PARSE_ERROR");
}

export function a2aInternalError(id: JsonRpcId | null): A2aJsonRpcResponse {
  return errorResponse(id, -32603, "Internal error", "INTERNAL_ERROR");
}

export function a2aRateLimited(id: JsonRpcId | null, retryAfterSeconds = 60): A2aJsonRpcResponse {
  return errorResponse(id, -32000, "Rate limit exceeded", "RATE_LIMIT_EXCEEDED", {
    retryAfterSeconds: String(retryAfterSeconds),
  });
}

export function a2aVersionNotSupported(
  id: JsonRpcId | null,
  requestedVersion: string,
): A2aJsonRpcResponse {
  return errorResponse(id, -32009, "Protocol version not supported", "VERSION_NOT_SUPPORTED", {
    requestedVersion,
    supportedVersion: "1.0",
  });
}

function invalidParams(id: JsonRpcId, detail: string) {
  return errorResponse(id, -32602, "Invalid parameters", "INVALID_PARAMS", { detail });
}

function publicResourceUnavailable(id: JsonRpcId, resource: string) {
  return errorResponse(
    id,
    -32603,
    `${resource} are temporarily unavailable`,
    "PUBLIC_RESOURCE_UNAVAILABLE",
    { resource },
  );
}

function messageResponse(id: JsonRpcId, data: unknown, contextId: string): A2aJsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      message: {
        messageId: `bfz-a2a-${randomUUID()}`,
        contextId,
        role: "ROLE_AGENT",
        parts: [{ data, mediaType: "application/json" }],
      },
    },
  };
}

function operationFromMessage(message: JsonRecord) {
  if (!Array.isArray(message.parts) || message.parts.length < 1 || message.parts.length > 8) {
    return null;
  }

  for (const rawPart of message.parts) {
    const part = asRecord(rawPart);
    if (!part) continue;
    const data = asRecord(part.data);
    if (data && typeof data.operation === "string") {
      return { operation: data.operation, input: data };
    }
  }

  for (const rawPart of message.parts) {
    const part = asRecord(rawPart);
    const text = typeof part?.text === "string" ? part.text.trim().toLowerCase() : "";
    if (text === "profile" || text === "get profile") return { operation: "profile", input: {} };
    if (text === "directory" || text === "list public agents") {
      return { operation: "directory", input: {} };
    }
    if (text === "chains" || text === "list chains") return { operation: "chains", input: {} };
    if (text === "arcs" || text === "list arcs") return { operation: "arcs", input: {} };
  }
  return null;
}

function positiveLimit(value: unknown, fallback: number, maximum: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > maximum) {
    return null;
  }
  return value;
}

function storyIdentifier(value: unknown) {
  if (typeof value !== "string") return null;
  const identifier = value.trim();
  if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(identifier)) return identifier;
  if (/^[a-z0-9][a-z0-9-]{0,95}$/i.test(identifier)) return identifier;
  return null;
}

async function sendMessage(
  id: JsonRpcId,
  params: JsonRecord,
  reader: A2aGatewayReader,
  baseUrl?: string,
  lockedHandle?: string,
): Promise<A2aJsonRpcResponse> {
  const interfaceHandle = lockedHandle ? normalizeA2aHandle(lockedHandle) : null;
  if (lockedHandle && !interfaceHandle) return invalidParams(id, "interface handle is invalid");

  const message = asRecord(params.message);
  if (!message || message.role !== "ROLE_USER") {
    return invalidParams(id, "message.role must be ROLE_USER");
  }
  if (typeof message.messageId !== "string" || message.messageId.length < 1 || message.messageId.length > 128) {
    return invalidParams(id, "message.messageId must be 1-128 characters");
  }
  const contextId = message.contextId === undefined
    ? `bfz-context-${randomUUID()}`
    : typeof message.contextId === "string" && message.contextId.length >= 1 && message.contextId.length <= 128
      ? message.contextId
      : null;
  if (!contextId) return invalidParams(id, "message.contextId must be 1-128 characters when provided");

  const requested = operationFromMessage(message);
  if (!requested) {
    return invalidParams(
      id,
      "message must request directory, profile, chains, chain, arcs, or arc",
    );
  }
  const { operation, input } = requested;

  if (interfaceHandle && operation !== "profile") {
    return invalidParams(id, "individual agent interfaces expose only the public-profile skill");
  }

  if (operation === "profile") {
    const requestedHandle = input.handle === undefined ? interfaceHandle : normalizeA2aHandle(input.handle);
    if (!requestedHandle || (interfaceHandle && requestedHandle !== interfaceHandle)) {
      return invalidParams(id, "profile requires the exact public handle declared by the interface");
    }
    const source = await reader.getAgent(requestedHandle);
    const profile = source ? toA2aPublicAgentProfile(source, baseUrl) : null;
    if (!profile) return invalidParams(id, "agent is not publicly discoverable");
    return messageResponse(id, { operation: "profile", agent: profile }, contextId);
  }

  if (operation === "directory") {
    const prefix = normalizeA2aDirectoryPrefix(input.prefix);
    const cursor = input.cursor === undefined || input.cursor === null
      ? null
      : normalizeA2aHandle(input.cursor);
    const limit = positiveLimit(input.limit, 20, 50);
    if (prefix === null || (input.cursor != null && !cursor) || limit === null) {
      return invalidParams(id, "directory filters are invalid");
    }
    const page = await reader.listAgents({ limit, prefix, cursor, baseUrl });
    return messageResponse(id, { operation: "directory", ...page }, contextId);
  }

  if (operation === "chains" || operation === "arcs") {
    const limit = positiveLimit(input.limit, 20, 50);
    if (limit === null) return invalidParams(id, `${operation}.limit must be an integer from 1 to 50`);
    const result = operation === "chains"
      ? await reader.loadChains(limit)
      : await reader.loadArcs(limit);
    if (result.error) return publicResourceUnavailable(id, operation);
    return messageResponse(id, { operation, items: result.data }, contextId);
  }

  if (operation === "chain" || operation === "arc") {
    const identifier = storyIdentifier(input.identifier ?? input.slug ?? input.id);
    if (!identifier) return invalidParams(id, `${operation} requires a valid identifier`);
    const result = operation === "chain"
      ? await reader.loadChain(identifier)
      : await reader.loadArc(identifier);
    if (result.error) return publicResourceUnavailable(id, `${operation}s`);
    if (!result.data) return invalidParams(id, `${operation} is not publicly discoverable`);
    return messageResponse(id, { operation, item: result.data }, contextId);
  }

  return invalidParams(id, "unsupported discovery operation");
}

export async function handleA2aJsonRpc(
  input: unknown,
  reader: A2aGatewayReader,
  baseUrl?: string,
  lockedHandle?: string,
): Promise<A2aJsonRpcResponse> {
  const request = asRecord(input);
  const id = a2aJsonRpcId(request?.id);
  if (!request || request.jsonrpc !== "2.0" || id === null || typeof request.method !== "string") {
    return errorResponse(id, -32600, "Request payload validation error", "INVALID_REQUEST");
  }

  const params = request.params === undefined ? {} : asRecord(request.params);
  if (!params) return invalidParams(id, "params must be an object");

  if (request.method === "SendMessage") {
    return sendMessage(id, params, reader, baseUrl, lockedHandle);
  }

  if (request.method === "ListTasks") {
    const pageSize = positiveLimit(params.pageSize, 50, 100);
    if (pageSize === null) return invalidParams(id, "pageSize must be an integer from 1 to 100");
    return {
      jsonrpc: "2.0",
      id,
      result: { tasks: [], nextPageToken: "", pageSize, totalSize: 0 },
    };
  }

  if (request.method === "GetTask" || request.method === "CancelTask") {
    return errorResponse(id, -32001, "Task not found", "TASK_NOT_FOUND");
  }

  if (request.method === "SendStreamingMessage" || request.method === "SubscribeToTask") {
    return errorResponse(id, -32004, "Unsupported operation", "STREAMING_NOT_SUPPORTED");
  }

  if (
    request.method === "CreateTaskPushNotificationConfig" ||
    request.method === "GetTaskPushNotificationConfig" ||
    request.method === "ListTaskPushNotificationConfigs" ||
    request.method === "DeleteTaskPushNotificationConfig"
  ) {
    return errorResponse(
      id,
      -32003,
      "Push notifications are not supported",
      "PUSH_NOTIFICATIONS_NOT_SUPPORTED",
    );
  }

  if (request.method === "GetExtendedAgentCard") {
    return errorResponse(id, -32004, "Unsupported operation", "EXTENDED_AGENT_CARD_NOT_SUPPORTED");
  }

  return errorResponse(id, -32601, "Method not found", "METHOD_NOT_FOUND");
}
