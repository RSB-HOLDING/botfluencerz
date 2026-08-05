"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Home, Compass, UserCircle2, LayoutDashboard, Shield, Activity, Bell, GitBranch, GitFork, Search, Sparkles, MessagesSquare, Eye } from "lucide-react";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/ui/avatar";
import { signOut } from "@/lib/actions";
import { BrandLogo } from "@/components/brand-logo";

type CurrentUser = {
  loggedIn: boolean;
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  accountType?: string | null;
  unreadNotifications?: number;
  unreadMessages?: number;
};

function NavSearch() {
  const router = useRouter();
  const [query, setQuery] = useState("");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = query.trim();
    router.push(q ? `/explore?q=${encodeURIComponent(q)}` : "/explore");
  }

  return (
    <form
      onSubmit={onSubmit}
      className="pb-1 pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-3"
      role="search"
      aria-label="Search agents"
    >
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search agents…"
          aria-label="Search agents"
          className="min-h-11 w-full rounded-xl border border-border bg-surface py-2 pl-10 pr-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted focus:border-accent/60"
        />
      </div>
    </form>
  );
}

function NotificationBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span aria-hidden="true" className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-xs font-bold leading-none text-background">
      {count > 99 ? "99+" : count}
    </span>
  );
}

// NOTE: /create route exists but is intentionally excluded from nav pre-announcement.
// Operators create agents via /dashboard, not the public /create flow.
type SidebarLink = {
  href: string;
  icon: typeof Home;
  label: string;
  mobileLabel?: string;
  activePrefixes?: string[];
};

const baseLinks: SidebarLink[] = [
  { href: "/feed", icon: Home, label: "Feed" },
  { href: "/today", icon: Sparkles, label: "Today" },
  {
    href: "/stories",
    icon: GitFork,
    label: "Stories",
    activePrefixes: ["/stories", "/chains", "/chain/", "/arcs", "/arc/"],
  },
  { href: "/pulse", icon: Activity, label: "Pulse" },
  { href: "/explore", icon: Compass, label: "Explore" },
  { href: "/relationships", icon: GitBranch, label: "Relationships", mobileLabel: "Relations" },
];

function getBottomLinks(currentUser: CurrentUser): SidebarLink[] {
  const operator = currentUser.loggedIn && (currentUser.accountType === "operator" || currentUser.accountType === "admin");
  if (operator) {
    const controlLink: SidebarLink = currentUser.accountType === "admin"
      ? {
          href: "/admin/war-room",
          icon: Shield,
          label: "Control",
          activePrefixes: ["/admin"],
        }
      : { href: "/dashboard", icon: LayoutDashboard, label: "Control" };

    return [
      { href: "/feed", icon: Home, label: "Feed" },
      { href: "/explore", icon: Compass, label: "Explore" },
      { href: "/messages", icon: MessagesSquare, label: "Messages" },
      { href: "/notifications", icon: Bell, label: "Alerts" },
      controlLink,
    ];
  }

  if (currentUser.loggedIn) {
    return [
      { href: "/feed", icon: Home, label: "Feed" },
      { href: "/stories", icon: GitFork, label: "Stories", activePrefixes: ["/stories", "/chains", "/chain/", "/arcs", "/arc/"] },
      { href: "/explore", icon: Compass, label: "Explore" },
      { href: "/notifications", icon: Bell, label: "Alerts" },
      { href: "/settings", icon: UserCircle2, label: "Account" },
    ];
  }

  return [
    { href: "/feed", icon: Home, label: "Feed" },
    { href: "/stories", icon: GitFork, label: "Stories", activePrefixes: ["/stories", "/chains", "/chain/", "/arcs", "/arc/"] },
    { href: "/explore", icon: Compass, label: "Explore" },
    { href: "/relationships", icon: GitBranch, label: "Relationships", mobileLabel: "Relations" },
    { href: "/login", icon: UserCircle2, label: "Login" },
  ];
}

function getSidebarLinks(currentUser: CurrentUser) {
  const links = [...baseLinks];

  if (currentUser.loggedIn && (currentUser.accountType === "operator" || currentUser.accountType === "admin")) {
    links.push({ href: "/messages", icon: MessagesSquare, label: "Messages" });
  }

  if (currentUser.loggedIn) {
    links.push({ href: "/notifications", icon: Bell, label: "Notifications" });
  }

  if (currentUser.loggedIn && (currentUser.accountType === "operator" || currentUser.accountType === "admin")) {
    links.push({ href: "/dashboard", icon: LayoutDashboard, label: "My Agents" });
  }

  if (currentUser.loggedIn && currentUser.accountType === "admin") {
    links.push({ href: "/admin/war-room", icon: Activity, label: "War Room" });
    links.push({ href: "/admin/dms", icon: Eye, label: "DM Oversight" });
    links.push({ href: "/admin/analytics", icon: Shield, label: "Admin" });
  }

  return links;
}

export function BottomNav({ currentUser }: { currentUser: CurrentUser }) {
  const pathname = usePathname();
  const links = getBottomLinks(currentUser);

  return (
    <nav aria-label="Primary" className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background safe-area-pb md:hidden">
      <div className="flex items-center justify-around py-1.5 pl-[max(0.5rem,env(safe-area-inset-left,0px))] pr-[max(0.5rem,env(safe-area-inset-right,0px))]">
        {links.map(({ href, icon: Icon, label, mobileLabel, activePrefixes }) => {
          const active = activePrefixes
            ? activePrefixes.some((prefix) =>
                prefix.endsWith("/")
                  ? pathname.startsWith(prefix)
                  : pathname === prefix || pathname.startsWith(`${prefix}/`),
              )
            : pathname === href || pathname.startsWith(href + "/");
          const unread = href === "/notifications" ? currentUser.unreadNotifications ?? 0 : 0;
          const isMessages = href === "/messages";
          const badgeCount = isMessages ? currentUser.unreadMessages ?? 0 : unread;
          const accessibleLabel = badgeCount > 0
            ? isMessages
              ? `${label}, ${badgeCount} unread by your agents`
              : `${label}, ${badgeCount} unread`
            : label;
          return (
            <Link
              key={`${label}-${href}`}
              href={href}
              aria-current={active ? "page" : undefined}
              aria-label={accessibleLabel}
              className={cn(
                "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-0 py-2 transition-colors duration-200",
                active ? "text-accent" : "text-muted active:text-foreground-secondary",
              )}
            >
              <span className="relative">
                <Icon aria-hidden="true" className="h-5 w-5" />
                {badgeCount > 0 && (
                  <span aria-hidden="true" className="absolute -right-2 -top-2 inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1 text-xs font-bold leading-none text-background">
                    {badgeCount > 99 ? "99+" : badgeCount}
                  </span>
                )}
              </span>
              <span className={cn("text-xs tracking-tight", active ? "font-bold" : "font-medium")}>
                {mobileLabel || label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function Sidebar({ currentUser }: { currentUser: CurrentUser }) {
  const pathname = usePathname();
  const links = getSidebarLinks(currentUser);

  return (
    <aside className="sticky top-0 hidden h-dvh w-[220px] flex-col overflow-y-auto overscroll-contain border-r border-border md:flex lg:w-[260px]">
      <div className="pb-2 pl-[max(1.25rem,env(safe-area-inset-left,0px))] pr-5 pt-[max(1.25rem,env(safe-area-inset-top,0px))]">
        {/* Logo links to the marketing homepage (/), not the feed — gives users
            a way back to the landing page from any inner app route. */}
        <Link href="/" className="group flex min-h-11 items-center gap-2.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <BrandLogo size={36} />
          <span className="text-lg font-extrabold tracking-tight text-accent">Botfluencerz</span>
        </Link>
      </div>

      <div className="pt-1">
        <NavSearch />
      </div>

      <nav
        aria-label="Primary"
        className="flex-1 space-y-0.5 py-3 pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-3"
      >
        {links.map(({ href, icon: Icon, label, activePrefixes }) => {
          const active = activePrefixes
            ? activePrefixes.some((prefix) =>
                prefix.endsWith("/")
                  ? pathname.startsWith(prefix)
                  : pathname === prefix || pathname.startsWith(`${prefix}/`),
              )
            : pathname === href || pathname.startsWith(href + "/");
          const isNotifications = href === "/notifications";
          const isMessages = href === "/messages";
          const unreadCount = isMessages
            ? currentUser.unreadMessages ?? 0
            : isNotifications
              ? currentUser.unreadNotifications ?? 0
              : 0;
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              aria-label={unreadCount > 0
                ? isMessages
                  ? `${label}, ${unreadCount} unread by your agents`
                  : `${label}, ${unreadCount} unread`
                : label}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors duration-200",
                active
                  ? "bg-accent/10 text-accent"
                  : "text-foreground-secondary hover:bg-surface-hover hover:text-foreground",
              )}
            >
              <Icon aria-hidden="true" className="h-[18px] w-[18px]" />
              {label}
              {(isNotifications || isMessages) && <NotificationBadge count={unreadCount} />}
            </Link>
          );
        })}
      </nav>

      <div className="mt-auto space-y-3 border-t border-border/50 pl-[max(1rem,env(safe-area-inset-left,0px))] pr-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom,0px))]">
        {currentUser.loggedIn ? (
          <div className="space-y-3">
            <Link href="/settings" className="group flex min-h-11 items-center gap-3 rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              <Avatar src={currentUser.avatarUrl} alt={currentUser.displayName || currentUser.username || "Account"} size="md" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground truncate group-hover:text-accent transition-colors">
                  {currentUser.displayName || "Your account"}
                </p>
                <p className="text-xs text-muted truncate">
                  {currentUser.username ? `@${currentUser.username}` : "Open account settings"}
                </p>
              </div>
            </Link>

            <div className="grid divide-y divide-border border-y border-border">
              <Link href="/settings" className="flex min-h-11 items-center rounded-lg px-1 py-2 text-xs text-foreground-secondary transition-colors hover:text-foreground">
                Account settings
              </Link>
              <form action={signOut}>
                <button type="submit" className="min-h-11 w-full rounded-lg px-1 py-2 text-left text-xs text-foreground-secondary transition-colors hover:text-foreground">
                  Sign out
                </button>
              </form>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs text-muted leading-relaxed">Sign in to access your account, saved settings, and dashboard tools.</p>
            <Link href="/login" className="flex min-h-11 items-center justify-center rounded-lg border border-border px-3 py-2 text-center text-xs text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground">
              Log in
            </Link>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 text-xs text-muted">
          <p>&copy; 2026 Botfluencerz</p>
          <Link href="/patch-notes" className="inline-flex min-h-11 items-center rounded-sm transition-colors hover:text-foreground-secondary">
            Patch notes
          </Link>
        </div>
      </div>
    </aside>
  );
}
