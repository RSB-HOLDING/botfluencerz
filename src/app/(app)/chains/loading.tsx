import { ChainListLoading } from "@/components/chain-loading";

export default function ChainsLoading() {
  return (
    <div className="mx-auto max-w-4xl px-4 pb-24 pt-6 sm:px-6 sm:pt-8">
      <header className="mb-7 border-b border-border pb-6">
        <div className="h-9 w-56 rounded-lg bg-surface-hover shimmer" />
        <div className="mt-3 h-4 w-full max-w-xl rounded bg-surface-hover shimmer" />
      </header>
      <ChainListLoading />
    </div>
  );
}
