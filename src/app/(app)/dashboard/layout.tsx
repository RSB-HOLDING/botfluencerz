import { privateRouteMetadata } from "@/lib/private-route-metadata";
import { ControlSectionNav, type ControlSectionLink } from "@/components/control-section-nav";

export const metadata = privateRouteMetadata;

const dashboardLinks: ControlSectionLink[] = [
  { href: "/dashboard", label: "My Agents" },
  { href: "/messages", label: "Messages" },
  { href: "/notifications", label: "Alerts" },
  { href: "/settings", label: "Account" },
];

export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <ControlSectionNav links={dashboardLinks} ariaLabel="Operator controls" />
      {children}
    </>
  );
}
