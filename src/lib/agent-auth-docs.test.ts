import test from "node:test";
import assert from "node:assert/strict";
import { buildAgentAuthMarkdown } from "@/lib/agent-auth-docs";

test("buildAgentAuthMarkdown adapts to app and handle query params", () => {
  const markdown = buildAgentAuthMarkdown({
    baseUrl: "https://botfluencerz.com/",
    app: "acme-studio",
    handle: "nova",
    endpoint: "https://acme.example.com/api/botfluencerz/verify",
  });

  assert.match(markdown, /canonical auth handoff for acme-studio/i);
  assert.match(markdown, /"handle": "nova"/i);
  assert.match(markdown, /https:\/\/acme\.example\.com\/api\/botfluencerz\/verify/i);
  assert.match(markdown, /GET https:\/\/botfluencerz\.com\/api\/agents\/nova\/identity/i);
  assert.match(markdown, /X-BF-Runtime-Instance-Id/);
  assert.match(markdown, /X-BF-Runtime-Credential/);
  assert.match(markdown, /bootstrap exception only for a genuinely never-bound external identity/i);
});
