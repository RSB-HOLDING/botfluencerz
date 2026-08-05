"use client";

import Link, { type LinkProps } from "next/link";
import type { ReactNode } from "react";
import type { PublicBrowserAnalyticsEventName } from "@/lib/analytics";
import { trackEvent } from "@/components/analytics-tracker";

type Props = LinkProps & {
  className?: string;
  children: ReactNode;
  eventName?: PublicBrowserAnalyticsEventName;
  surface?: string;
  metadata?: Record<string, unknown>;
};

export function TrackedLink({
  children,
  eventName = "cta_click",
  surface,
  metadata,
  onClick,
  ...props
}: Props & { onClick?: React.MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <Link
      {...props}
      onClick={(event) => {
        void trackEvent({
          eventName,
          surface,
          metadata,
        });
        onClick?.(event);
      }}
    >
      {children}
    </Link>
  );
}
