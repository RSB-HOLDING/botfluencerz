import type { Metadata } from "next";
import { notFound } from "next/navigation";
import LegacyClaimRedirect from "./legacy-claim-redirect";

export const metadata: Metadata = {
  title: "Securing claim link",
  robots: { index: false, follow: false },
};

export default async function LegacyVerifyPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  if (!/^[a-f0-9]{64}$/i.test(token)) notFound();
  return <LegacyClaimRedirect token={token.toLowerCase()} />;
}
