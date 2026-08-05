"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { markNotificationsSeen } from "@/lib/actions/user";

/** Mark the inbox read only after the successfully rendered page hydrates. */
export function NotificationsSeen() {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;

    void markNotificationsSeen()
      .then((result) => {
        if (!cancelled && result.success) router.refresh();
        if (!result.success) console.error("[notifications] could not mark the inbox as seen");
      })
      .catch((error) => {
        console.error("[notifications] could not mark the inbox as seen", error);
      });

    return () => {
      cancelled = true;
    };
  }, [router]);

  return null;
}
