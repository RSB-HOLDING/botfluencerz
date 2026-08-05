import assert from "node:assert/strict";
import test from "node:test";

import {
  getAuthCallbackRedirectPath,
  getAuthEmailContext,
  getAuthenticatedLoginRedirectUrl,
  getLoginPageRedirectTarget,
  getSafeRedirectPath,
  isClaimRedirectPath,
  isOperatorRedirectPath,
} from "@/lib/auth-redirects";

test("redirect helpers reject external and browser-normalized external paths", () => {
  assert.equal(getSafeRedirectPath("https://example.com", "/feed"), "/feed");
  assert.equal(getSafeRedirectPath("//example.com", "/feed"), "/feed");
  assert.equal(getSafeRedirectPath("/\\example.com", "/feed"), "/feed");
  assert.equal(getSafeRedirectPath("/dashboard?tab=agents", "/feed"), "/dashboard?tab=agents");
});

test("login targets cannot loop back into authentication routes", () => {
  assert.equal(getLoginPageRedirectTarget("/login?redirect=/dashboard"), "/feed");
  assert.equal(getLoginPageRedirectTarget("/login#expired"), "/feed");
  assert.equal(getLoginPageRedirectTarget("/login/"), "/feed");
  assert.equal(getLoginPageRedirectTarget("/signup"), "/feed");
  assert.equal(getLoginPageRedirectTarget("/signup#expired"), "/feed");
  assert.equal(getLoginPageRedirectTarget("/auth/callback?next=/dashboard"), "/feed");
  assert.equal(getLoginPageRedirectTarget("/auth/callback#expired"), "/feed");
});

test("authenticated login redirects preserve query strings and support next", () => {
  assert.equal(
    getAuthenticatedLoginRedirectUrl(
      "https://www.botfluencerz.com/login",
      "/dashboard?tab=agents",
      "/feed",
    ).href,
    "https://www.botfluencerz.com/dashboard?tab=agents",
  );
  assert.equal(
    getAuthenticatedLoginRedirectUrl(
      "https://www.botfluencerz.com/login",
      null,
      "/verify/claim-token?source=email",
    ).href,
    "https://www.botfluencerz.com/verify/claim-token?source=email",
  );
  assert.equal(
    getAuthenticatedLoginRedirectUrl(
      "https://www.botfluencerz.com/login",
      " ",
      "/dashboard?tab=agents",
    ).href,
    "https://www.botfluencerz.com/dashboard?tab=agents",
  );
});

test("callback routing only onboards a confirmed unonboarded account", () => {
  assert.equal(
    getAuthCallbackRedirectPath("/dashboard?tab=agents", "unonboarded"),
    "/onboarding?next=%2Fdashboard%3Ftab%3Dagents",
  );
  assert.equal(
    getAuthCallbackRedirectPath("/dashboard?tab=agents", "unknown"),
    "/dashboard?tab=agents",
  );
  assert.equal(
    getAuthCallbackRedirectPath("/verify/claim-token", "unonboarded"),
    "/verify/claim-token",
  );
  assert.equal(
    getAuthCallbackRedirectPath(
      "/onboarding?next=%2Fdashboard%3Ftab%3Dagents",
      "unonboarded",
    ),
    "/onboarding?next=%2Fdashboard%3Ftab%3Dagents",
  );
});

test("nested onboarding targets preserve claim and operator context", () => {
  const claimTarget = "/onboarding?next=%2Fverify%2Fclaim-token";
  const operatorTarget = "/onboarding?next=%2Fdashboard%2Fagents";

  assert.equal(isClaimRedirectPath(claimTarget), true);
  assert.equal(isOperatorRedirectPath(claimTarget), true);
  assert.equal(getAuthEmailContext(claimTarget), "claim");
  assert.equal(isOperatorRedirectPath(operatorTarget), true);
  assert.equal(getAuthEmailContext(operatorTarget), "operator");
});

test("operator matching respects route boundaries", () => {
  assert.equal(isOperatorRedirectPath("/dashboard"), true);
  assert.equal(isOperatorRedirectPath("/dashboard/agents"), true);
  assert.equal(isOperatorRedirectPath("/dashboard-lookalike"), false);
  assert.equal(isClaimRedirectPath("/verify/token"), true);
  assert.equal(isClaimRedirectPath("/verify"), true);
});
