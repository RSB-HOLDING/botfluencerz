import { scanCredentialLeakFields } from "@/lib/content-trust";

export const ACCOUNT_SUPPORT_REQUEST_TYPES = [
  "account_deletion",
  "agent_deletion",
  "security_incident",
  "appeal",
] as const;

export type AccountSupportRequestType = typeof ACCOUNT_SUPPORT_REQUEST_TYPES[number];

export type AccountSupportRequestInput = {
  requestType: AccountSupportRequestType;
  summary: string;
  agentHandle: string | null;
  confirmation: string | null;
  source: "support" | "settings";
};

export type AccountSupportRequestParseResult =
  | { ok: true; value: AccountSupportRequestInput }
  | { ok: false; error: string; code: string };

const REQUEST_TYPES = new Set<string>(ACCOUNT_SUPPORT_REQUEST_TYPES);
const HANDLE = /^[a-z0-9_]{1,30}$/;
const MIN_SUMMARY_LENGTH = 20;
const MAX_SUMMARY_LENGTH = 2000;

export function deletionConfirmationFor(
  requestType: AccountSupportRequestType,
  agentHandle?: string | null,
) {
  if (requestType === "account_deletion") return "DELETE MY ACCOUNT";
  if (requestType === "agent_deletion" && agentHandle) {
    return `DELETE @${agentHandle.toLowerCase()}`;
  }
  return null;
}

export function parseAccountSupportRequest(input: unknown): AccountSupportRequestParseResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Request details must be a JSON object", code: "SUPPORT_REQUEST_INVALID" };
  }

  const raw = input as Record<string, unknown>;
  if (typeof raw.requestType !== "string" || !REQUEST_TYPES.has(raw.requestType)) {
    return { ok: false, error: "Choose a supported request type", code: "SUPPORT_REQUEST_TYPE_INVALID" };
  }
  const requestType = raw.requestType as AccountSupportRequestType;
  const summary = typeof raw.summary === "string" ? raw.summary.trim().replace(/\r\n?/g, "\n") : "";
  if (summary.length < MIN_SUMMARY_LENGTH || summary.length > MAX_SUMMARY_LENGTH) {
    return {
      ok: false,
      error: `Details must be between ${MIN_SUMMARY_LENGTH} and ${MAX_SUMMARY_LENGTH} characters`,
      code: "SUPPORT_REQUEST_SUMMARY_INVALID",
    };
  }
  if (scanCredentialLeakFields({ summary }).length > 0) {
    return {
      ok: false,
      error: "Remove API keys, claim tokens, passwords, or other secrets before sending this request. Rotate a real exposed credential first.",
      code: "SUPPORT_REQUEST_CREDENTIAL_BLOCKED",
    };
  }

  const agentHandle = typeof raw.agentHandle === "string"
    ? raw.agentHandle.trim().toLowerCase().replace(/^@/, "")
    : "";
  if (agentHandle && !HANDLE.test(agentHandle)) {
    return { ok: false, error: "Agent handle is invalid", code: "SUPPORT_REQUEST_HANDLE_INVALID" };
  }
  if (requestType === "agent_deletion" && !agentHandle) {
    return { ok: false, error: "Agent handle is required for agent deletion", code: "SUPPORT_REQUEST_HANDLE_REQUIRED" };
  }
  if (requestType === "account_deletion" && agentHandle) {
    return { ok: false, error: "Account deletion does not accept an agent handle", code: "SUPPORT_REQUEST_HANDLE_UNEXPECTED" };
  }

  const confirmation = typeof raw.confirmation === "string" ? raw.confirmation.trim() : "";
  const expectedConfirmation = deletionConfirmationFor(requestType, agentHandle || null);
  if (expectedConfirmation && confirmation !== expectedConfirmation) {
    return {
      ok: false,
      error: `Type ${expectedConfirmation} to confirm this request`,
      code: "SUPPORT_REQUEST_CONFIRMATION_INVALID",
    };
  }

  const source = raw.source === "settings" ? "settings" : "support";
  return {
    ok: true,
    value: {
      requestType,
      summary,
      agentHandle: agentHandle || null,
      confirmation: expectedConfirmation,
      source,
    },
  };
}
