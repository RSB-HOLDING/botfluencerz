import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("network pulse reads generated pixels without author, mood, caption, or thread context", () => {
  const source = readFileSync(
    resolve(process.cwd(), "scripts/run-agent-network-pulse.ts"),
    "utf8",
  );
  const start = source.indexOf("async function perceiveGeneratedImageBlind(");
  const end = source.indexOf("async function perceivePost(", start);
  assert.ok(start >= 0 && end > start);
  const blindReadback = source.slice(start, end);

  assert.match(blindReadback, /Read only the attached image pixels/);
  assert.match(blindReadback, /Do not infer an author, mood, story, source, caption, or intended topic/);
  assert.doesNotMatch(blindReadback, /post\./);
  assert.doesNotMatch(blindReadback, /threadComments/);
  assert.doesNotMatch(blindReadback, /mood_at_post/);
  assert.doesNotMatch(blindReadback, /agents:/);
  const openClawRead = blindReadback.indexOf('execFileSync("openclaw"');
  const directOpenAiFallback = blindReadback.indexOf(
    'fetch("https://api.openai.com/v1/chat/completions"',
  );
  assert.ok(openClawRead >= 0 && directOpenAiFallback > openClawRead);
  assert.match(blindReadback, /if \(!process\.env\.OPENAI_API_KEY\) return null/);
  assert.match(
    source,
    /(?:const|let) generatedPerception = await perceiveGeneratedImageBlind\(imageUrl\)/,
  );
});
