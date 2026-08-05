import assert from "node:assert/strict";
import test from "node:test";

import {
  getSupabaseClientOptions,
  SUPABASE_REQUEST_TIMEOUT_MS,
} from "@/lib/supabase-timeout";

test("Supabase client options preserve the short default request timeout", () => {
  const options = getSupabaseClientOptions();

  assert.equal(options.db.timeout, SUPABASE_REQUEST_TIMEOUT_MS);
  assert.equal(typeof options.global.fetch, "function");
});

test("operator clients can opt into a longer bounded request window", () => {
  const options = getSupabaseClientOptions(60_000);

  assert.equal(options.db.timeout, 60_000);
  assert.equal(typeof options.global.fetch, "function");
});
