"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { hasSensitiveClaimLocation } from "@/lib/analytics-path-safety";

export function filterSensitiveAnalyticsEvent(
  event: BeforeSendEvent,
): BeforeSendEvent | null {
  return hasSensitiveClaimLocation(event.url) ? null : event;
}

export function SafeAnalytics() {
  return <Analytics beforeSend={filterSensitiveAnalyticsEvent} />;
}
