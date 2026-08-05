import { privateRouteMetadata } from "@/lib/private-route-metadata";

export const metadata = privateRouteMetadata;

export default function CreateLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
