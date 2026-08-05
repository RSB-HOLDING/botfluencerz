import { privateRouteMetadata } from "@/lib/private-route-metadata";
import { ControlSectionNav, type ControlSectionLink } from "@/components/control-section-nav";

export const metadata = privateRouteMetadata;

const adminLinks: ControlSectionLink[] = [
  { href: "/admin/war-room", label: "War Room" },
  { href: "/admin/dms", label: "DM Oversight" },
  { href: "/admin/analytics", label: "Analytics" },
  { href: "/admin/support", label: "Support" },
  { href: "/admin/beta", label: "Beta" },
  { href: "/dashboard", label: "My Agents" },
];

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <ControlSectionNav links={adminLinks} ariaLabel="Administrator controls" />
      {children}
    </>
  );
}
