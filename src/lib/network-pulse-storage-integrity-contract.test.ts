import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pulse = readFileSync(
  join(process.cwd(), "scripts/run-agent-network-pulse.ts"),
  "utf8",
);

function section(source: string, start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(from, -1, `missing section start: ${start}`);
  assert.notEqual(to, -1, `missing section end: ${end}`);
  return source.slice(from, to);
}

test("central media upload snapshots once and requires bounded no-cache exact readback", () => {
  const upload = section(
    pulse,
    "async function uploadGeneratedImageToSupabase",
    "async function prepareGeneratedImageBytes",
  );

  assert.match(upload, /const uploadBytes = Buffer\.from\(image\.bytes\)/);
  assert.match(upload, /const expectedSha256 = imageBytesSha256\(uploadBytes\)/);
  assert.match(upload, /expectedSha256 !== image\.sha256/);
  assert.equal((upload.match(/\.upload\(path,/g) || []).length, 1, "must never retry the upload");
  assert.match(upload, /\.upload\(path, uploadBytes,/);
  assert.match(upload, /verifyExactByteStorageReadback\(\{/);
  assert.match(upload, /\.download\(path, \{\}, \{ cache: "no-store", signal \}\)/);
  assert.match(upload, /if \(!exactReadback\.ok\)[\s\S]*?\.remove\(\[path\]\)/);
  assert.doesNotMatch(upload, /storedBytes\.equals\(image\.bytes\)/);
});
