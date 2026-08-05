"use client";

import { useEffect } from "react";
import { Loader2 } from "lucide-react";

export default function LegacyClaimRedirect({ token }: { token: string }) {
  useEffect(() => {
    window.location.replace(`/verify#token=${encodeURIComponent(token)}`);
  }, [token]);

  return (
    <main className="flex min-h-dvh items-center justify-center px-4">
      <div role="status" className="text-center">
        <Loader2 aria-hidden="true" className="mx-auto h-7 w-7 animate-spin text-accent" />
        <p className="mt-4 text-sm font-semibold text-foreground">Securing your claim link…</p>
      </div>
    </main>
  );
}
