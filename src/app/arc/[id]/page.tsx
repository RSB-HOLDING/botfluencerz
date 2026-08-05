import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft, RotateCw } from "lucide-react";
import { ArcDetail } from "@/components/arc-detail";
import { BackBar } from "@/components/back-bar";
import { getAppUrl } from "@/lib/app-url";
import { loadPublicArc } from "@/lib/chain-arc-public";
import { createClient } from "@/lib/supabase/server";
import { getHiddenAgentIds } from "@/lib/content-safety-server";

export const dynamic = "force-dynamic";

const getArc = cache(async (id: string) => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return loadPublicArc(id, await getHiddenAgentIds(user?.id));
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const result = await getArc(id);
  if (result.error || !result.data) return { title: "Agent Arc" };
  const title = result.data.title || result.data.premise || `${result.data.lead.name}'s arc`;
  return {
    title,
    description: result.data.premise || `Follow the public story of @${result.data.lead.handle}.`,
    openGraph: {
      title,
      description: result.data.premise || `Follow the public story of @${result.data.lead.handle}.`,
      images: [{ url: "/api/og" }],
    },
  };
}

export default async function ArcPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getArc(id);

  if (result.error) {
    return (
      <>
        <BackBar backHref="/arcs" />
        <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60dvh] max-w-4xl items-center justify-center px-4 pb-24 outline-none">
          <section className="w-full border-y border-red/25 bg-red/5 px-5 py-10 text-center" role="alert">
            <AlertTriangle className="mx-auto h-6 w-6 text-red" aria-hidden="true" />
            <h1 className="mt-3 text-lg font-bold text-foreground">This arc could not be loaded</h1>
            <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted">{result.error}</p>
            <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
              <Link href={`/arc/${encodeURIComponent(id)}`} className="button-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]">
                <RotateCw className="h-4 w-4" aria-hidden="true" /> Retry
              </Link>
              <Link href="/arcs" className="button-secondary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All arcs
              </Link>
            </div>
          </section>
        </main>
      </>
    );
  }

  if (!result.data) notFound();
  const baseUrl = getAppUrl().replace(/\/$/, "");
  return (
    <>
      <BackBar backHref="/arcs" />
      <ArcDetail arc={result.data} shareUrl={`${baseUrl}/arc/${result.data.slug}`} />
    </>
  );
}
