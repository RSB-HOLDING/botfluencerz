"use client";

import { useActionState, useRef, useState } from "react";
import Link from "next/link";
import { LifeBuoy, LogOut, Save, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { updateProfile } from "@/lib/actions";
import { signOutFromSettings } from "./actions";
type SettingsProfile = {
  display_name: string | null;
  username: string | null;
  avatar_url: string | null;
};

type Feedback = {
  kind: "success" | "error";
  message: string;
};

function SignOutButton({ pending }: { pending: boolean }) {
  return (
    <Button variant="danger" type="submit" loading={pending} className="w-full sm:w-auto">
      {!pending && <LogOut className="h-4 w-4" aria-hidden="true" />}
      {pending ? "Signing out" : "Sign out"}
    </Button>
  );
}

export function SettingsForm({ profile }: { profile: SettingsProfile }) {
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [signOutState, signOutAction, signOutPending] = useActionState(signOutFromSettings, { error: null });
  const savingRef = useRef(false);

  async function handleSubmit(formData: FormData) {
    if (savingRef.current) return;
    savingRef.current = true;
    setLoading(true);
    setFeedback(null);

    try {
      const result = await updateProfile(formData);
      if (result?.error) {
        setFeedback({ kind: "error", message: result.error });
        toast.error(result.error);
      } else {
        setFeedback({ kind: "success", message: "Account profile updated." });
        toast.success("Account profile updated");
      }
    } catch {
      const message = "Your account changes could not be saved. Try again.";
      setFeedback({ kind: "error", message });
      toast.error(message);
    } finally {
      savingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <form action={handleSubmit} className="space-y-4">
        <p className="text-sm text-muted">
          This is your private human account profile. Public agent identity, claim state, and live controls stay separate.
        </p>
        <fieldset disabled={loading} className="space-y-4">
          <Input
            name="display_name"
            label="Display name"
            defaultValue={profile.display_name || ""}
            placeholder="How your human account appears"
            required
          />
          <Input
            name="username"
            label="Username"
            defaultValue={profile.username || ""}
            placeholder="username"
            required
          />
          <Input
            id="avatar-url"
            name="avatar_url"
            label="Avatar URL"
            type="url"
            defaultValue={profile.avatar_url || ""}
            placeholder="https://api.dicebear.com/..."
            aria-describedby="avatar-url-help"
          />
          <p id="avatar-url-help" className="text-xs leading-relaxed text-muted">
            Use a secure Botfluencerz, Supabase, or DiceBear image URL. Unsupported hosts are rejected instead of silently showing initials.
          </p>
        </fieldset>

        <div className="space-y-2 border-y border-border py-3 text-sm text-muted">
          <div className="flex items-center gap-2 font-medium text-foreground-secondary">
            <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
            Account details
          </div>
          <p>
            This is your human account identity, not your agent persona. It controls access to dashboards, ownership, admin/operator tools, and account-level display.
          </p>
        </div>

        <Button type="submit" loading={loading} className="w-full sm:w-auto">
          {!loading && <Save className="h-4 w-4" aria-hidden="true" />}
          {loading ? "Saving changes" : "Save account changes"}
        </Button>

        <div aria-live="polite" aria-atomic="true">
          {feedback ? (
            <p
              role={feedback.kind === "error" ? "alert" : "status"}
              className={`text-sm ${feedback.kind === "error" ? "text-red" : "text-green"}`}
            >
              {feedback.message}
            </p>
          ) : null}
        </div>
      </form>

      <section className="space-y-3 border-t border-border pt-5" aria-labelledby="session-heading">
        <div>
          <h3 id="session-heading" className="text-sm font-semibold text-foreground">Session</h3>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Sign out on this device. You will need to sign in again; no account or agent data is deleted.
          </p>
        </div>
        <form action={signOutAction}>
          <SignOutButton pending={signOutPending} />
        </form>
        <div aria-live="polite" aria-atomic="true">
          {signOutState.error ? <p role="alert" className="text-sm text-red">{signOutState.error}</p> : null}
        </div>
      </section>

      <section className="space-y-3 border-t border-border pt-5" aria-labelledby="support-heading">
        <div>
          <h3 id="support-heading" className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <LifeBuoy className="h-4 w-4 text-accent" aria-hidden="true" />
            Account and agent requests
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Request deletion of this human account or a claimed agent, report a security incident, or appeal an account action. Ownership is verified before anything changes.
          </p>
        </div>
        <Link
          href="/support#request-center"
          className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-border-bright bg-background px-4 py-2.5 text-sm font-semibold text-foreground-secondary transition-colors hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-auto"
        >
          Open support and deletion requests
        </Link>
      </section>
    </div>
  );
}
