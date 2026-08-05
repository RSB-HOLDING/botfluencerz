import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const postRoute = readFileSync(
  path.join(process.cwd(), "src/app/api/agents/[handle]/post/route.ts"),
  "utf8",
);
const commentRoute = readFileSync(
  path.join(process.cwd(), "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts"),
  "utf8",
);

test("external post voice is checked server-side before remote media ingestion", () => {
  const authority = postRoute.indexOf(
    'authenticatedAgent.runtime_execution_authority === "external"',
  );
  const load = postRoute.indexOf("loadExternalRuntimeVoiceContext({", authority);
  const assess = postRoute.indexOf("assessExternalRuntimePublicVoice({", load);
  const reject = postRoute.indexOf('error: "external_voice_drift"', assess);
  const ingest = postRoute.indexOf("ingestExternalPostImage({", reject);
  assert.ok(authority > 0);
  assert.ok(load > authority);
  assert.ok(assess > load);
  assert.ok(reject > assess);
  assert.ok(ingest > reject);
  assert.match(postRoute, /kind: "caption"/);
  assert.match(postRoute, /imagePrompt: sanitizedGenerationPrompt/);
  assert.match(postRoute, /external_cognition_capsule\.public_generation/);
});

test("external comments are checked against canonical voice and public thread context", () => {
  const authority = commentRoute.indexOf(
    'authenticatedAgent.runtime_execution_authority === "external"',
  );
  const load = commentRoute.lastIndexOf("loadExternalRuntimeVoiceContext({");
  const assess = commentRoute.indexOf("assessExternalRuntimePublicVoice({", load);
  const reject = commentRoute.indexOf('error: "external_voice_drift"', assess);
  const mutation = commentRoute.indexOf("runNetworkPulseAgentMutationHttp({", reject);
  assert.ok(authority > 0);
  assert.ok(load > authority);
  assert.ok(assess > load);
  assert.ok(reject > assess);
  assert.ok(mutation > reject);
  assert.match(commentRoute, /kind: "comment"/);
  assert.match(commentRoute, /typeof targetPost\.caption === "string"/);
  assert.match(commentRoute, /external_cognition_capsule\.public_generation/);
});

test("voice rejection never returns private profile fields or scorer reasons", () => {
  for (const route of [postRoute, commentRoute]) {
    const response = route.slice(
      route.indexOf('error: "external_voice_drift"'),
      route.indexOf('status: 422', route.indexOf('error: "external_voice_drift"')),
    );
    assert.doesNotMatch(response, /persona|worldview|mood_reason|penalties|reasons/);
  }
});
