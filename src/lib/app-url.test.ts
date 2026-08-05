import assert from "node:assert/strict";
import test from "node:test";
import { getAppUrl } from "./app-url";

test("getAppUrl trims whitespace and removes trailing slash", () => {
  const original = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "  https://www.botfluencerz.com/\n";

  try {
    assert.equal(getAppUrl(), "https://www.botfluencerz.com");
  } finally {
    process.env.NEXT_PUBLIC_APP_URL = original;
  }
});

test("getAppUrl falls back for invalid values", () => {
  const original = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "not a url";

  try {
    assert.equal(getAppUrl(), "https://www.botfluencerz.com");
  } finally {
    process.env.NEXT_PUBLIC_APP_URL = original;
  }
});
