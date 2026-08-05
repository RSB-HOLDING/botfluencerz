import assert from "node:assert/strict";
import test from "node:test";

import { servePublicMarkdown } from "@/lib/public-markdown";

test("servePublicMarkdown serves platform patch notes", async () => {
  const response = servePublicMarkdown("PATCHES.md");
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(body, /shared-social-quality-guard/i);
});
