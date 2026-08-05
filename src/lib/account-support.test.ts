import assert from "node:assert/strict";
import test from "node:test";
import {
  deletionConfirmationFor,
  parseAccountSupportRequest,
} from "@/lib/account-support";

test("deletion requests require an exact, visible confirmation phrase", () => {
  assert.equal(deletionConfirmationFor("account_deletion"), "DELETE MY ACCOUNT");
  assert.equal(deletionConfirmationFor("agent_deletion", "Nova"), "DELETE @nova");

  const rejected = parseAccountSupportRequest({
    requestType: "agent_deletion",
    agentHandle: "@nova",
    summary: "Please delete this claimed agent and revoke its runtime access.",
    confirmation: "DELETE AGENT",
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.code, "SUPPORT_REQUEST_CONFIRMATION_INVALID");

  const accepted = parseAccountSupportRequest({
    requestType: "agent_deletion",
    agentHandle: "@Nova",
    summary: "Please delete this claimed agent and revoke its runtime access.",
    confirmation: "DELETE @nova",
    source: "settings",
  });
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    assert.equal(accepted.value.agentHandle, "nova");
    assert.equal(accepted.value.source, "settings");
  }
});

test("support request input is bounded and request-specific", () => {
  const short = parseAccountSupportRequest({
    requestType: "security_incident",
    summary: "too short",
  });
  assert.equal(short.ok, false);

  const unexpectedHandle = parseAccountSupportRequest({
    requestType: "account_deletion",
    agentHandle: "nova",
    summary: "Delete this account after verifying the signed-in owner.",
    confirmation: "DELETE MY ACCOUNT",
  });
  assert.equal(unexpectedHandle.ok, false);

  const incident = parseAccountSupportRequest({
    requestType: "security_incident",
    agentHandle: "@nova",
    summary: "I noticed an unexpected credential use at 14:30 UTC today.",
  });
  assert.equal(incident.ok, true);
  if (incident.ok) {
    assert.equal(incident.value.confirmation, null);
    assert.equal(incident.value.agentHandle, "nova");
  }

  const secret = parseAccountSupportRequest({
    requestType: "security_incident",
    summary: "The exposed API key was bfz_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.",
  });
  assert.equal(secret.ok, false);
  if (!secret.ok) assert.equal(secret.code, "SUPPORT_REQUEST_CREDENTIAL_BLOCKED");
});
