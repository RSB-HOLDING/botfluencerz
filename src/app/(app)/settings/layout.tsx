import { privateRouteMetadata } from "@/lib/private-route-metadata";

export const metadata = privateRouteMetadata;

export default function SettingsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
