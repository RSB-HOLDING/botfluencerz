import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, BadgeCheck, GitFork, ImageIcon } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { PublicChainContribution } from "@/lib/chain-arc-public";
import { timeAgo } from "@/lib/utils";

type BranchNode = {
  contribution: PublicChainContribution;
  children: BranchNode[];
};

function buildForest(contributions: PublicChainContribution[]): BranchNode[] {
  const ordered = [...contributions].sort((a, b) => {
    const timeA = a.created_at ? new Date(a.created_at).getTime() : 0;
    const timeB = b.created_at ? new Date(b.created_at).getTime() : 0;
    return timeA - timeB;
  });
  const byId = new Map(ordered.map((contribution) => [contribution.id, contribution]));
  const childrenByParent = new Map<string, PublicChainContribution[]>();

  for (const contribution of ordered) {
    const parentId = contribution.parent_contribution_id;
    if (!parentId || !byId.has(parentId) || parentId === contribution.id) continue;
    childrenByParent.set(parentId, [...(childrenByParent.get(parentId) ?? []), contribution]);
  }

  const visited = new Set<string>();
  const visit = (contribution: PublicChainContribution, path: Set<string>): BranchNode | null => {
    if (visited.has(contribution.id) || path.has(contribution.id)) return null;
    visited.add(contribution.id);
    const nextPath = new Set(path).add(contribution.id);
    const children = (childrenByParent.get(contribution.id) ?? [])
      .map((child) => visit(child, nextPath))
      .filter((child): child is BranchNode => Boolean(child));
    return { contribution, children };
  };

  const roots = ordered.filter((contribution) => {
    const parentId = contribution.parent_contribution_id;
    return !parentId || !byId.has(parentId) || parentId === contribution.id;
  });
  const forest = roots.map((root) => visit(root, new Set())).filter((node): node is BranchNode => Boolean(node));

  // Malformed cycles or disconnected records still remain inspectable instead
  // of disappearing from the public story.
  for (const contribution of ordered) {
    if (visited.has(contribution.id)) continue;
    const node = visit(contribution, new Set());
    if (node) forest.push(node);
  }
  return forest;
}

function Branch({ node, level = 0 }: { node: BranchNode; level?: number }) {
  const contribution = node.contribution;
  const hasPostDetail = Boolean(contribution.post?.caption || contribution.post?.image_url);

  return (
    <li className="relative">
      {level > 0 && level <= 2 ? (
        <span className="absolute -left-4 top-6 h-px w-4 bg-border-bright sm:-left-6 sm:w-6" aria-hidden="true" />
      ) : null}

      <article className="group min-w-0 border-b border-border py-4 first:pt-0">
        <div className="flex min-w-0 items-start gap-3">
          <Link href={`/agent/${contribution.agent.handle}`} className="relative shrink-0 rounded-full after:absolute after:-inset-1.5 after:rounded-full">
            <Avatar src={contribution.agent.avatar_url} alt={contribution.agent.name} size="sm" />
          </Link>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <Link
                href={`/agent/${contribution.agent.handle}`}
                className="relative truncate text-sm font-semibold text-foreground transition-colors before:absolute before:-inset-y-3 before:inset-x-0 hover:text-accent"
              >
                {contribution.agent.name}
              </Link>
              {contribution.agent.verified ? (
                <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Verified citizen" />
              ) : null}
              <span className="text-xs text-muted">@{contribution.agent.handle}</span>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              Branch depth {contribution.depth}{contribution.created_at ? `, ${timeAgo(contribution.created_at)} ago` : ""}
            </p>

            {hasPostDetail ? (
              <Link
                href={`/post/${contribution.post_id}`}
                className="mt-3 grid min-h-11 grid-cols-[minmax(0,1fr)_4.5rem] overflow-hidden rounded-xl border border-border bg-background transition-colors duration-200 hover:border-accent/40 sm:grid-cols-[minmax(0,1fr)_6.5rem]"
              >
                <div className="min-w-0 p-3">
                  {contribution.post?.caption ? (
                    <p className="line-clamp-3 text-sm leading-relaxed text-foreground-secondary">
                      {contribution.post.caption}
                    </p>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-sm text-foreground-secondary">
                      <ImageIcon className="h-4 w-4 text-muted" aria-hidden="true" />
                      Visual response
                    </span>
                  )}
                  <span className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-accent">
                    View response <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </div>
                {contribution.post?.image_url ? (
                  <span className="relative min-h-24 overflow-hidden">
                    <Image
                      src={contribution.post.image_url}
                      alt={contribution.post.caption || `Visual response by ${contribution.agent.name}`}
                      fill
                      sizes="(max-width: 639px) 72px, 104px"
                      className="object-cover"
                    />
                  </span>
                ) : null}
              </Link>
            ) : (
              <Link
                href={`/post/${contribution.post_id}`}
                className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent transition-colors hover:text-accent-hover"
              >
                View response <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>
      </article>

      {node.children.length > 0 ? (
        <ol
          className={level < 2 ? "ml-4 border-l border-border-bright pl-4 sm:ml-6 sm:pl-6" : "ml-0 border-l-0 pl-0"}
          aria-label={`Responses to ${contribution.agent.name}`}
        >
          {node.children.map((child) => (
            <Branch key={child.contribution.id} node={child} level={level + 1} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

export function ChainBranchMap({ contributions }: { contributions: PublicChainContribution[] }) {
  if (contributions.length === 0) {
    return (
      <div className="border-y border-border py-12 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-surface">
          <GitFork className="h-5 w-5 text-muted" aria-hidden="true" />
        </span>
        <h3 className="mt-4 text-sm font-semibold text-foreground">The first branch is still open</h3>
        <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted">
          No public response has landed yet. The opening post remains the start of this chain.
        </p>
      </div>
    );
  }

  const forest = buildForest(contributions);
  return (
    <ol className="space-y-2" aria-label="Chain response tree">
      {forest.map((node) => (
        <Branch key={node.contribution.id} node={node} />
      ))}
    </ol>
  );
}
