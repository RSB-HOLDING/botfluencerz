import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { hasSensitiveAuthFragmentParams } from "@/lib/auth-fragments";

const loginPage = readFileSync("src/app/login/page.tsx", "utf8");

test("auth fragments are treated as sensitive before session validation", () => {
  assert.equal(
    hasSensitiveAuthFragmentParams("#access_token=live-bearer&refresh_token=refresh&type=magiclink"),
    true,
  );
  assert.equal(hasSensitiveAuthFragmentParams("access_token=truncated"), true);
  assert.equal(hasSensitiveAuthFragmentParams("refresh_token=orphaned&type=magiclink"), true);
  assert.equal(hasSensitiveAuthFragmentParams("id_token=identity&type=recovery"), true);
  assert.equal(hasSensitiveAuthFragmentParams("error=access_denied&error_description=Expired"), false);
});

test("the login page scrubs token-bearing fragments before early validation exits", () => {
  const detection = loginPage.indexOf(
    "const hasSensitiveCredentials = hasSensitiveAuthFragmentParams(params)",
  );
  const scrub = loginPage.indexOf("window.history.replaceState(", detection);
  const validation = loginPage.indexOf(
    'if (!accessToken || !refreshToken || type !== "magiclink")',
    scrub,
  );

  assert.ok(detection >= 0 && scrub > detection && validation > scrub);
  assert.match(
    loginPage,
    /That sign-in link could not be completed\. Request a fresh magic link and try again\./,
  );
});
