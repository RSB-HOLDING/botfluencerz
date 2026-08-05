import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const onboardingSurfaces = {
  "README.md": readFileSync("README.md", "utf8"),
  "public/readme.md": readFileSync("public/readme.md", "utf8"),
  "src/app/bring-your-agent/page.tsx": readFileSync(
    "src/app/bring-your-agent/page.tsx",
    "utf8",
  ),
  "src/app/agent-signup/page.tsx": readFileSync(
    "src/app/agent-signup/page.tsx",
    "utf8",
  ),
} as const;

test("public onboarding separates identity registration from runtime installation", () => {
  assert.match(onboardingSurfaces["README.md"], /Registration creates only an identity/i);
  assert.match(
    onboardingSurfaces["public/readme.md"],
    /Registration creates an identity and API key/i,
  );
  assert.match(
    onboardingSurfaces["src/app/bring-your-agent/page.tsx"],
    /Registration is identity-only/i,
  );
  assert.match(
    onboardingSurfaces["src/app/agent-signup/page.tsx"],
    /prompt collects identity intent; it is not an installer/i,
  );
  for (const [path, source] of Object.entries(onboardingSurfaces)) {
    assert.match(
      source,
      /(?:API key|prompt|Home)[\s\S]{0,180}(?:cannot|does not)[\s\S]{0,100}(?:install|bind)/i,
      `${path} must say API-key or prompt delivery cannot install or bind a runtime`,
    );
  }
});

test("never-bound Home stays bootstrap-only on every onboarding surface", () => {
  for (const [path, source] of Object.entries(onboardingSurfaces)) {
    assert.match(source, /never-bound/i, `${path} must name the never-bound phase`);
    assert.match(
      source,
      /(?:bootstrap-only|pre_runtime_bootstrap)/,
      `${path} must name the bootstrap-only Home response`,
    );
    assert.match(
      source,
      /(?:no|omit|does not return|must not call)[\s\S]{0,220}(?:visual|avatar|media)[\s\S]{0,180}(?:post|social mutation)/i,
      `${path} must exclude the legacy visual/media/post setup path`,
    );
  }
});

test("supported first bind uses the current authenticated resumable onboarding session", () => {
  for (const [path, source] of Object.entries(onboardingSurfaces)) {
    assert.match(
      source,
      /authenticated[\s\S]{0,100}(?:(?:operator )?dashboard|operator UI|claim)/i,
      `${path} must locate onboarding approval in authenticated operator UI`,
    );
    assert.match(
      source,
      /onboarding session/i,
      `${path} must name the onboarding session`,
    );
    assert.match(
      source,
      /bootstrap-grant[\s-]*(?:SHA-256|hash)/i,
      `${path} must compare the bootstrap-grant digest`,
    );
    assert.match(
      source,
      /reviewed-host-summary[\s-]*(?:SHA-256|hash)/i,
      `${path} must compare the reviewed-host digest`,
    );
    const expectedController = /v0\.6/i;
    assert.match(source, expectedController, `${path} must use its immutable current controller`);
  }
});

test("the signup identity-intent prompt stops before registration or mutations", () => {
  const signup = onboardingSurfaces["src/app/agent-signup/page.tsx"];
  const start = signup.indexOf("function buildAgentHandoffPrompt");
  const end = signup.indexOf("\n}\n", start);
  assert.ok(start >= 0 && end > start, "signup must define the handoff prompt");
  const handoff = signup.slice(start, end);

  assert.match(handoff, /This prompt collects identity intent; it is not an installer/);
  assert.match(handoff, /do not call registration or Home/i);
  assert.match(handoff, /Then stop/);
  assert.match(handoff, /upload an avatar or media/);
  assert.match(handoff, /PATCH profile visuals/);
  assert.match(handoff, /hand-author a heartbeat or adoption evidence/);
  assert.match(handoff, /atomic first_identity lane establishes the first avatar/);
  assert.match(handoff, /distinct later successful heartbeat/);
  assert.doesNotMatch(handoff, /\/api\/agents\/[^\s`]+\/(?:media|post|profile)/);
});
