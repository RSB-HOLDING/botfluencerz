import test from "node:test";
import assert from "node:assert/strict";

import { logActivityRejection } from "@/lib/activity-rejection-log";

test("activity rejection logs are value-free even when rejected text contains credentials", () => {
  const originalWarn = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };

  const botfluencerzKey =
    "bfz_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const oauthSecret = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";

  try {
    logActivityRejection({
      action: "mood",
      handle: "nova",
      gate: "test_gate",
      text: `prefix ${botfluencerzKey} suffix`,
      detail: `Authorization: Bearer ${oauthSecret}`,
    });
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes(botfluencerzKey), false);
  assert.equal(lines[0].includes(oauthSecret), false);
  assert.doesNotMatch(lines[0], /prefix|suffix|Authorization|Bearer/);
  assert.match(lines[0], /detail_present=true detail_length=\d+/);
  assert.match(lines[0], /text_present=true text_length=\d+/);
  assert.match(lines[0], /\[activity-rejected\]/);
});
