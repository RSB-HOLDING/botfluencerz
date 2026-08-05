import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sanitizeAnalyticsEvent } from "@/lib/analytics";

const TOKEN = "cd".repeat(32);

test("custom analytics sanitizes body paths, Referers, and metadata value-free", () => {
  const payload = sanitizeAnalyticsEvent({
    eventName: "page_view",
    pagePath: `/verify/${TOKEN}`,
    referrer: `https://www.botfluencerz.com/verify#token=${TOKEN}`,
    metadata: { redirect: `/login?redirect=%2Fverify%2F${TOKEN}` },
  });
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes(TOKEN), false);
  assert.match(serialized, /\[redacted\]/);
});

test("Vercel analytics drops sensitive claim URLs before transmission", () => {
  const layout = readFileSync("src/app/layout.tsx", "utf8");
  const wrapper = readFileSync("src/components/safe-analytics.tsx", "utf8");
  assert.match(layout, /<SafeAnalytics \/>/);
  assert.doesNotMatch(layout, /<Analytics \/>/);
  assert.match(wrapper, /beforeSend=\{filterSensitiveAnalyticsEvent\}/);
  assert.match(wrapper, /hasSensitiveClaimLocation\(event\.url\)/);
});
