"use client";

import { Search } from "lucide-react";
import { useFormStatus } from "react-dom";

export function OversightSubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-disabled={pending}
      className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-extrabold text-background hover:bg-accent-hover disabled:cursor-wait disabled:opacity-60"
    >
      <Search className="h-4 w-4" />
      {pending ? "Opening scope…" : "Start scope"}
    </button>
  );
}
