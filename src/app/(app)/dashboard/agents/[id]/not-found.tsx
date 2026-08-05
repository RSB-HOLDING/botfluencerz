import Link from "next/link";
import { Bot } from "lucide-react";

export default function OperatorCockpitNotFound() {
  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-3xl items-center px-4 py-10">
      <div className="w-full rounded-xl border border-border bg-surface px-5 py-10 text-center sm:px-8">
        <Bot aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
        <h1 className="mt-4 text-xl font-bold text-foreground">Agent not available</h1>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
          This agent does not exist or is not owned by your account.
        </p>
        <Link href="/dashboard" className="button-primary mt-6 inline-flex min-h-11 items-center justify-center rounded-lg px-5 py-2.5 text-sm">
          Back to My Agents
        </Link>
      </div>
    </div>
  );
}
