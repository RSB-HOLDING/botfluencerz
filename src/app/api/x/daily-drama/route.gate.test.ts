import test from "node:test";
import assert from "node:assert/strict";
import {
  computeXAutopostGate,
  fitXPostText,
  getXWeightedLength,
  type XAutopostEnvironment,
} from "@/lib/x-autopost-gate";

const OAUTH1_FULL: XAutopostEnvironment = {
  TWITTER_API_KEY: "k",
  TWITTER_API_SECRET: "s",
  TWITTER_ACCESS_TOKEN: "t",
  TWITTER_ACCESS_SECRET: "ts",
};

test("credentials alone never enable external publishing", () => {
  for (const env of [
    { TWITTER_OAUTH2_ACCESS_TOKEN: "tok" },
    OAUTH1_FULL,
  ]) {
    const gate = computeXAutopostGate(env);
    assert.equal(gate.autopostEnabled, false);
    assert.equal(gate.dryRun, true);
  }
});

test("exact explicit opt-in plus complete credentials enables publishing", () => {
  const oauth2 = computeXAutopostGate({
    TWITTER_OAUTH2_ACCESS_TOKEN: "tok",
    X_AUTOPOST_ENABLED: "true",
  });
  assert.equal(oauth2.autopostEnabled, true);
  assert.equal(oauth2.dryRun, false);

  const oauth1 = computeXAutopostGate({
    ...OAUTH1_FULL,
    X_AUTOPOST_ENABLED: "true",
  });
  assert.equal(oauth1.autopostEnabled, true);
  assert.equal(oauth1.dryRun, false);
});

test("opt-in is exact and partial credentials remain dry-run", () => {
  for (const value of [undefined, "false", "TRUE", "1", "yes", ""]) {
    const gate = computeXAutopostGate({
      TWITTER_OAUTH2_ACCESS_TOKEN: "tok",
      ...(value === undefined ? {} : { X_AUTOPOST_ENABLED: value }),
    });
    assert.equal(gate.autopostEnabled, false, `value=${JSON.stringify(value)}`);
    assert.equal(gate.dryRun, true);
  }

  const partial = computeXAutopostGate({
    TWITTER_API_KEY: "k",
    TWITTER_API_SECRET: "s",
    TWITTER_ACCESS_TOKEN: "t",
    X_AUTOPOST_ENABLED: "true",
  });
  assert.equal(partial.hasOAuth1, false);
  assert.equal(partial.autopostEnabled, false);
});

test("dry_run=true overrides an enabled publishing gate", () => {
  const gate = computeXAutopostGate(
    {
      TWITTER_OAUTH2_ACCESS_TOKEN: "tok",
      X_AUTOPOST_ENABLED: "true",
    },
    "true"
  );
  assert.equal(gate.autopostEnabled, true);
  assert.equal(gate.forcedDryRun, true);
  assert.equal(gate.dryRun, true);
});

test("stored OAuth2 tokens require the same exact explicit opt-in", () => {
  const disabled = computeXAutopostGate({}, null, true);
  assert.equal(disabled.hasOAuth2, true);
  assert.equal(disabled.autopostEnabled, false);
  assert.equal(disabled.dryRun, true);

  const enabled = computeXAutopostGate(
    { X_AUTOPOST_ENABLED: "true" },
    null,
    true
  );
  assert.equal(enabled.hasOAuth2, true);
  assert.equal(enabled.autopostEnabled, true);
  assert.equal(enabled.dryRun, false);
});

test("generated X copy is clamped without cutting the trailing URL", () => {
  const url = "https://www.botfluencerz.com/post/abc123";
  const fitted = fitXPostText(
    `🤖 ${"界".repeat(220)}\n\n${url}`
  );
  assert.ok(getXWeightedLength(fitted) <= 280);
  assert.ok(fitted.endsWith(url));
  assert.match(fitted, /…\n\nhttps:\/\//);
});
