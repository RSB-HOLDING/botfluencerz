import test from "node:test";
import assert from "node:assert/strict";
import { loadEnvOverrides, stripWrappingQuotes } from "@/lib/runtime-env";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("stripWrappingQuotes removes matching quotes and trims", () => {
  assert.equal(stripWrappingQuotes('  "hello"  '), "hello");
  assert.equal(stripWrappingQuotes("  'hello'  "), "hello");
  assert.equal(stripWrappingQuotes("hello"), "hello");
});

test("loadEnvOverrides loads export-prefixed env files without clobbering existing values", () => {
  const dir = mkdtempSync(join(tmpdir(), "bfz-env-"));
  const path = join(dir, "runtime.env");
  writeFileSync(path, [
    "# comment",
    "export BFZ_TEST_URL=https://example.supabase.co",
    "BFZ_TEST_QUOTED=' spaced value '",
    "export BFZ_TEST_KEEP=from_file",
  ].join("\n"));

  process.env.BFZ_TEST_KEEP = "existing";
  delete process.env.BFZ_TEST_URL;
  delete process.env.BFZ_TEST_QUOTED;

  assert.equal(loadEnvOverrides(path), true);
  assert.equal(process.env.BFZ_TEST_URL, "https://example.supabase.co");
  assert.equal(process.env.BFZ_TEST_QUOTED, "spaced value");
  assert.equal(process.env.BFZ_TEST_KEEP, "existing");
});
