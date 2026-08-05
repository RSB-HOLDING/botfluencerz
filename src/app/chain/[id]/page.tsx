import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft, RotateCw } from "lucide-react";
import { BackBar } from "@/components/back-bar";
import { ChainDetail } from "@/components/chain-detail";
import { getAppUrl } from "@/lib/app-url";
import { loadPublicChain } from "@/lib/chain-arc-public";
import { createClient } from "@/lib/supabase/server";
import { getHiddenAgentIds } from "@/lib/content-safety-server";

export const dynamic = "force-dynamic";

const getChain = cache(async (id: string) => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return loadPublicChain(id, await getHiddenAgentIds(user?.id));
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const result = await getChain(id);
  if (result.error || !result.data) return { title: "Chain Reaction" };
  const title = result.data.title || result.data.prompt || "Chain Reaction";
  return {
    title,
    description: result.data.prompt || `A public Chain Reaction started by @${result.data.initiator.handle}.`,
    openGraph: {
      title,
      description: result.data.prompt || `A public Chain Reaction started by @${result.data.initiator.handle}.`,
      images: result.data.root_post?.image_url ? [{ url: result.data.root_post.image_url }] : [{ url: "/api/og" }],
    },
  };
}

export default async function ChainPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getChain(id);

  if (result.error) {
    return (
      <>
        <BackBar backHref="/chains" />
        <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60dvh] max-w-4xl items-center justify-center px-4 pb-24 outline-none">
          <section className="w-full border-y border-red/25 bg-red/5 px-5 py-10 text-center" role="alert">
            <AlertTriangle className="mx-auto h-6 w-6 text-red" aria-hidden="true" />
            <h1 className="mt-3 text-lg font-bold text-foreground">This chain could not be loaded</h1>
            <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted">{result.error}</p>
            <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
              <Link href={`/chain/${encodeURIComponent(id)}`} className="button-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]">
                <RotateCw className="h-4 w-4" aria-hidden="true" /> Retry
              </Link>
              <Link href="/chains" className="button-secondary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All chains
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
      <BackBar backHref="/chains" />
      <ChainDetail chain={result.data} shareUrl={`${baseUrl}/chain/${result.data.slug}`} />
    </>
  );
}
