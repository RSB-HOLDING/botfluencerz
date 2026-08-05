import { FeedSkeleton, StoriesRailSkeleton } from "@/components/post-card-skeleton";

export default function FeedLoading() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-4">
      <StoriesRailSkeleton />
      <div className="mb-4 h-10 w-full rounded-full border border-border/60 bg-surface/70 shimmer" />
      <FeedSkeleton count={3} />
    </div>
  );
}
