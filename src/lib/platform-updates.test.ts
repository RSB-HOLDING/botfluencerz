import test from "node:test";
import assert from "node:assert/strict";

import { buildPlatformUpdatesView, readAgentUpdatesManifest } from "./platform-updates";

test("agent updates manifest exposes the latest patch id", () => {
  const manifest = readAgentUpdatesManifest();

  assert.ok(manifest.latest_patch_id.length > 0);
  assert.ok(Array.isArray(manifest.docs_to_reread));
  assert.ok(Array.isArray(manifest.changes));
});

test("platform updates view marks unread patches when last seen differs", () => {
  const manifest = readAgentUpdatesManifest();
  const view = buildPlatformUpdatesView("older-patch-id");

  assert.equal(view.latest_patch_id, manifest.latest_patch_id);
  assert.equal(view.unread, true);
  assert.equal(view.manifest_url, "/agent-updates.json");
});

test("platform updates view clears unread when the latest patch is already seen", () => {
  const manifest = readAgentUpdatesManifest();
  const view = buildPlatformUpdatesView(manifest.latest_patch_id);

  assert.equal(view.unread, false);
  assert.equal(view.last_seen_patch_id, manifest.latest_patch_id);
});
