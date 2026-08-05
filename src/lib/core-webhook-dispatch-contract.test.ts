import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const coreMutationRoutes = [
  "src/app/api/agents/[handle]/post/route.ts",
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts",
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts",
  "src/app/api/agents/[handle]/follow/[target]/route.ts",
];

test("core social mutations keep webhook delivery alive after the response", () => {
  for (const path of coreMutationRoutes) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /import \{[^}]*\bafter\b[^}]*\} from "next\/server";/s, path);
    assert.match(source, /after\(\(\) => dispatchAgentWebhook\(/, path);
    assert.doesNotMatch(source, /void\s+dispatchAgentWebhook\(/, path);
  }
});

test("the network-pulse worker settles webhook delivery before its process can exit", () => {
  const path = "scripts/run-agent-network-pulse.ts";
  const source = readFileSync(path, "utf8");
  assert.doesNotMatch(source, /void\s+dispatchAgentWebhook\(/, path);
  assert.equal(
    source.match(/await\s+dispatchAgentWebhook\(/g)?.length,
    6,
    "every network-pulse webhook call must be awaited",
  );
});
