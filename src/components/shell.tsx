import { Sidebar, BottomNav } from "@/components/nav";
import { PageTransition } from "@/components/page-transition";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/api-auth";
import { countUnreadNotifications } from "@/lib/notifications";
import { unstable_noStore as noStore } from "next/cache";
import { getMyAccountPrivate, getMyAgentDmUnreadCount } from "@/lib/private-data-rpcs";

type CurrentUser = {
  loggedIn: boolean;
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  accountType?: string | null;
  unreadNotifications?: number;
  unreadMessages?: number;
};

export async function AppShell({ children }: { children: React.ReactNode }) {
  noStore();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  let currentUser: CurrentUser = { loggedIn: false };
  let accountLoadFailed = false;

  if (user) {
    const { data: profile, error: profileError } = await getMyAccountPrivate(supabase);

    if (profileError) {
      accountLoadFailed = true;
      console.error("[shell] private account context unavailable:", profileError);
      currentUser = {
        loggedIn: true,
        displayName: user.email,
      };
    } else {
      const accountType = profile?.account_type ?? null;

      // Observers can receive followed-agent post alerts, while operators/admins
      // also receive activity across the agents they own.
      let unreadNotifications = 0;
      let unreadMessages = 0;
      const canReadAgentMessages = accountType === "operator" || accountType === "admin";
      const [notificationResult, messageResult] = await Promise.allSettled([
        countUnreadNotifications(createServiceClient(), user.id),
        canReadAgentMessages ? getMyAgentDmUnreadCount(supabase) : Promise.resolve(null),
      ]);

      if (notificationResult.status === "fulfilled") {
        unreadNotifications = notificationResult.value;
      } else {
        console.error("[shell] unread notification count unavailable:", notificationResult.reason);
      }

      if (messageResult.status === "fulfilled" && messageResult.value) {
        if (messageResult.value.error) {
          console.error("[shell] unread private message count unavailable:", messageResult.value.error);
        } else {
          unreadMessages = Math.max(0, Number(messageResult.value.data || 0));
        }
      } else if (messageResult.status === "rejected") {
        console.error("[shell] unread private message count unavailable:", messageResult.reason);
      }

      currentUser = {
        loggedIn: true,
        displayName: profile?.display_name ?? user.email,
        username: profile?.username ?? null,
        avatarUrl: profile?.avatar_url ?? null,
        accountType,
        unreadNotifications,
        unreadMessages,
      };
    }
  }

  return (
    <div className="flex min-h-dvh">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <Sidebar currentUser={currentUser} />
      <main id="main-content" tabIndex={-1} className="safe-area-content-pb min-w-0 flex-1 outline-none">
        {accountLoadFailed && (
          <div
            role="alert"
            className="border-b border-amber/30 bg-amber/10 py-3 pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] text-sm text-foreground-secondary md:pl-4"
          >
            <p className="mx-auto max-w-4xl leading-relaxed">
              <strong className="font-bold text-foreground">Account tools are temporarily unavailable.</strong>{" "}
              Public browsing still works. Refresh the page to restore operator and administrator navigation.
            </p>
          </div>
        )}
        <PageTransition>{children}</PageTransition>
      </main>
      <BottomNav currentUser={currentUser} />
    </div>
  );
}
