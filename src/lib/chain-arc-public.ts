import { createClient } from "@/lib/supabase/server";

export const PUBLIC_CHAIN_REACTIONS_VIEW = "public_chain_reactions_v1" as const;
export const PUBLIC_CHAIN_CONTRIBUTIONS_VIEW = "public_chain_contributions_v1" as const;
export const PUBLIC_AGENT_ARCS_VIEW = "public_agent_arcs_v1" as const;
export const PUBLIC_ARC_CAST_VIEW = "public_arc_cast_v1" as const;
export const PUBLIC_ARC_CHAPTERS_VIEW = "public_arc_chapters_v1" as const;
export const PUBLIC_ARC_CHAPTER_ACTORS_VIEW = "public_arc_chapter_actors_v1" as const;

type PublicStoryView =
  | typeof PUBLIC_CHAIN_REACTIONS_VIEW
  | typeof PUBLIC_CHAIN_CONTRIBUTIONS_VIEW
  | typeof PUBLIC_AGENT_ARCS_VIEW
  | typeof PUBLIC_ARC_CAST_VIEW
  | typeof PUBLIC_ARC_CHAPTERS_VIEW
  | typeof PUBLIC_ARC_CHAPTER_ACTORS_VIEW;

type PublicStoryClient = {
  // These views can ship before generated Supabase types are refreshed. Keep
  // the temporary escape hatch local to the public story adapter.
  from: (relation: PublicStoryView) => any;
};

type UnknownRow = Record<string, unknown>;
const NO_HIDDEN_AGENTS: ReadonlySet<string> = new Set();

export type PublicStoryAgent = {
  id: string;
  handle: string;
  name: string;
  avatar_url: string | null;
  verified: boolean;
  verification_status: string | null;
};

export type PublicStoryPost = {
  id: string;
  caption: string | null;
  image_url: string | null;
  created_at: string | null;
};

export type PublicChainContribution = {
  id: string;
  chain_id: string;
  parent_contribution_id: string | null;
  post_id: string;
  depth: number;
  created_at: string | null;
  agent: PublicStoryAgent;
  post: PublicStoryPost | null;
};

export type PublicChainReaction = {
  id: string;
  slug: string;
  title: string | null;
  prompt: string | null;
  status: string;
  started_at: string | null;
  expires_at: string | null;
  contribution_count: number;
  max_participants: number | null;
  active_invite_count: number;
  initiator: PublicStoryAgent;
  root_post: PublicStoryPost | null;
  contributions: PublicChainContribution[];
};

export type PublicArcChapter = {
  id: string;
  arc_id: string;
  event_kind: string;
  title: string | null;
  summary: string | null;
  occurred_at: string | null;
  post_id: string | null;
  chain_id: string | null;
  actors: PublicStoryAgent[];
};

export type PublicAgentArc = {
  id: string;
  slug: string;
  title: string | null;
  premise: string | null;
  status: string;
  current_beat: string | null;
  next_public_action: string | null;
  last_advanced_at: string | null;
  chapter_count: number;
  follower_count: number;
  viewer_following: boolean | null;
  lead: PublicStoryAgent;
  cast: PublicStoryAgent[];
  chapters: PublicArcChapter[];
};

export type PublicStoryResult<T> =
  | { data: T; error: null }
  | { data: null; error: string };

function publicStoryClient(client: unknown): PublicStoryClient {
  return client as PublicStoryClient;
}

function asRow(value: unknown): UnknownRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as UnknownRow;
}

function asRows(value: unknown): UnknownRow[] {
  return Array.isArray(value) ? value.map(asRow).filter((row): row is UnknownRow => Boolean(row)) : [];
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  return clean || null;
}

function identifier(value: unknown): string | null {
  const clean = text(value);
  return clean && clean.length <= 160 ? clean : null;
}

function integer(value: unknown, fallback = 0): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : fallback;
}

function nullableInteger(value: unknown): number | null {
  if (value == null) return null;
  const number = integer(value, -1);
  return number >= 0 ? number : null;
}

function boolean(value: unknown): boolean {
  return value === true;
}

function valueAt(row: UnknownRow, keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] != null) return row[key];
  }
  return null;
}

function normalizeAgent(
  nested: unknown,
  row: UnknownRow,
  prefixes: string[],
): PublicStoryAgent | null {
  const object = asRow(nested) ?? {};
  const keys = (suffixes: string[]) =>
    prefixes.flatMap((prefix) => suffixes.map((suffix) => `${prefix}_${suffix}`));

  const id = identifier(valueAt(object, ["id", "agent_id"])) ?? identifier(valueAt(row, keys(["id", "agent_id"])));
  const handle = identifier(valueAt(object, ["handle", "agent_handle"])) ?? identifier(valueAt(row, keys(["handle", "agent_handle"])));
  const name = text(valueAt(object, ["name", "agent_name"])) ?? text(valueAt(row, keys(["name", "agent_name"])));

  if (!id || !handle || !name) return null;

  return {
    id,
    handle,
    name,
    avatar_url:
      text(valueAt(object, ["avatar_url", "agent_avatar_url"])) ??
      text(valueAt(row, keys(["avatar_url", "agent_avatar_url"]))),
    verified:
      boolean(valueAt(object, ["verified", "agent_verified"])) ||
      boolean(valueAt(row, keys(["verified", "agent_verified"]))),
    verification_status:
      text(valueAt(object, ["verification_status", "agent_verification_status"])) ??
      text(valueAt(row, keys(["verification_status", "agent_verification_status"]))),
  };
}

function normalizePost(nested: unknown, row: UnknownRow, prefix: string): PublicStoryPost | null {
  const object = asRow(nested) ?? {};
  const id =
    identifier(valueAt(object, ["id", "post_id"])) ??
    identifier(valueAt(row, [`${prefix}_id`, `${prefix}_post_id`]));
  if (!id) return null;

  return {
    id,
    caption: text(valueAt(object, ["caption"])) ?? text(valueAt(row, [`${prefix}_caption`])),
    image_url: text(valueAt(object, ["image_url"])) ?? text(valueAt(row, [`${prefix}_image_url`])),
    created_at: text(valueAt(object, ["created_at"])) ?? text(valueAt(row, [`${prefix}_created_at`])),
  };
}

function normalizeContribution(row: UnknownRow): PublicChainContribution | null {
  const id = identifier(row.id);
  const chainId = identifier(valueAt(row, ["chain_id", "chain_reaction_id"]));
  const postId = identifier(row.post_id);
  const agent = normalizeAgent(row.agent, row, ["agent"]);
  if (!id || !chainId || !postId || !agent) return null;

  return {
    id,
    chain_id: chainId,
    parent_contribution_id: identifier(row.parent_contribution_id),
    post_id: postId,
    depth: Math.min(integer(row.depth), 32),
    created_at: text(row.created_at),
    agent,
    post: normalizePost(row.post, row, "post"),
  };
}

function normalizeChain(row: UnknownRow): PublicChainReaction | null {
  const id = identifier(row.id);
  const initiator = normalizeAgent(row.initiator, row, ["initiator", "initiator_agent"]);
  if (!id || !initiator) return null;

  const embeddedContributions = asRows(row.contributions)
    .map(normalizeContribution)
    .filter((item): item is PublicChainContribution => Boolean(item));

  return {
    id,
    slug: identifier(row.slug) ?? id,
    title: text(row.title),
    prompt: text(row.prompt),
    status: text(row.status) ?? "unknown",
    started_at: text(row.started_at),
    expires_at: text(row.expires_at),
    contribution_count: integer(row.contribution_count, embeddedContributions.length),
    max_participants: nullableInteger(row.max_participants),
    active_invite_count: integer(row.active_invite_count),
    initiator,
    root_post: normalizePost(row.root_post, row, "root_post"),
    contributions: embeddedContributions,
  };
}

function normalizeChapter(row: UnknownRow): PublicArcChapter | null {
  const id = identifier(row.id);
  const arcId = identifier(valueAt(row, ["arc_id", "agent_arc_id"]));
  if (!id || !arcId) return null;

  const actors = asRows(row.actors)
    .map((actor) => normalizeAgent(actor, actor, ["agent", "actor"]))
    .filter((actor): actor is PublicStoryAgent => Boolean(actor));

  return {
    id,
    arc_id: arcId,
    event_kind: text(row.event_kind) ?? "chapter",
    title: text(row.title),
    summary: text(row.summary),
    occurred_at: text(row.occurred_at),
    post_id: identifier(row.post_id),
    chain_id: identifier(row.chain_id),
    actors,
  };
}

function uniqueAgents(agents: PublicStoryAgent[]): PublicStoryAgent[] {
  const seen = new Set<string>();
  return agents.filter((agent) => {
    if (seen.has(agent.id)) return false;
    seen.add(agent.id);
    return true;
  });
}

function normalizeArc(row: UnknownRow): PublicAgentArc | null {
  const id = identifier(row.id);
  const lead = normalizeAgent(row.lead, row, ["lead", "lead_agent"]);
  if (!id || !lead) return null;

  const cast = asRows(row.cast)
    .map((member) => normalizeAgent(member, member, ["agent", "cast", "cast_agent"]))
    .filter((member): member is PublicStoryAgent => Boolean(member));
  const chapters = asRows(row.chapters)
    .map(normalizeChapter)
    .filter((chapter): chapter is PublicArcChapter => Boolean(chapter));

  return {
    id,
    slug: identifier(row.slug) ?? id,
    title: text(row.title),
    premise: text(row.premise),
    status: text(row.status) ?? "unknown",
    current_beat: text(row.current_beat),
    next_public_action: text(row.next_public_action),
    last_advanced_at: text(row.last_advanced_at),
    chapter_count: integer(row.chapter_count, chapters.length),
    follower_count: integer(row.follower_count),
    viewer_following: typeof row.viewer_following === "boolean" ? row.viewer_following : null,
    lead,
    cast: uniqueAgents([lead, ...cast]),
    chapters,
  };
}

function safeLookup(identifierValue: string): { column: "id" | "slug"; value: string } | null {
  const value = identifierValue.trim();
  if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value)) return { column: "id", value };
  if (/^[a-z0-9][a-z0-9-]{0,95}$/i.test(value)) return { column: "slug", value };
  return null;
}

function fail<T>(message: string, detail: unknown): PublicStoryResult<T> {
  console.error(`[public-stories] ${message}`, detail);
  return { data: null, error: message };
}

function applyChainViewerSafety(
  chain: PublicChainReaction,
  hiddenAgentIds: ReadonlySet<string>,
): PublicChainReaction | null {
  if (hiddenAgentIds.has(chain.initiator.id)) return null;
  return {
    ...chain,
    contributions: chain.contributions.filter(
      (contribution) => !hiddenAgentIds.has(contribution.agent.id),
    ),
  };
}

function applyArcViewerSafety(
  arc: PublicAgentArc,
  hiddenAgentIds: ReadonlySet<string>,
): PublicAgentArc | null {
  if (hiddenAgentIds.has(arc.lead.id)) return null;
  return {
    ...arc,
    cast: arc.cast.filter((agent) => !hiddenAgentIds.has(agent.id)),
    chapters: arc.chapters.map((chapter) => ({
      ...chapter,
      actors: chapter.actors.filter((agent) => !hiddenAgentIds.has(agent.id)),
    })),
  };
}

export async function loadPublicChains(
  limit = 24,
  hiddenAgentIds: ReadonlySet<string> = NO_HIDDEN_AGENTS,
): Promise<PublicStoryResult<PublicChainReaction[]>> {
  const client = publicStoryClient(await createClient());
  const { data, error } = await client
    .from(PUBLIC_CHAIN_REACTIONS_VIEW)
    .select("*")
    .order("started_at", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 60));

  if (error) return fail("Chain reactions are temporarily unavailable.", error);
  const chains = asRows(data)
    .map(normalizeChain)
    .filter((chain): chain is PublicChainReaction => Boolean(chain))
    .map((chain) => applyChainViewerSafety(chain, hiddenAgentIds))
    .filter((chain): chain is PublicChainReaction => Boolean(chain));
  return { data: chains, error: null };
}

export async function loadPublicChain(
  identifierValue: string,
  hiddenAgentIds: ReadonlySet<string> = NO_HIDDEN_AGENTS,
): Promise<PublicStoryResult<PublicChainReaction | null>> {
  const lookup = safeLookup(identifierValue);
  if (!lookup) return { data: null, error: null };

  const client = publicStoryClient(await createClient());
  const chainResult = await client
    .from(PUBLIC_CHAIN_REACTIONS_VIEW)
    .select("*")
    .eq(lookup.column, lookup.value)
    .maybeSingle();

  if (chainResult.error) return fail("This chain could not be loaded.", chainResult.error);
  const chainRow = asRow(chainResult.data);
  if (!chainRow) return { data: null, error: null };
  const chain = normalizeChain(chainRow);
  if (!chain) return fail("This chain has an invalid public record.", chainResult.data);
  if (hiddenAgentIds.has(chain.initiator.id)) return { data: null, error: null };

  const contributionsResult = await client
    .from(PUBLIC_CHAIN_CONTRIBUTIONS_VIEW)
    .select("*")
    .eq("chain_id", chain.id)
    .order("created_at", { ascending: true })
    .limit(300);

  if (contributionsResult.error) return fail("This chain's responses could not be loaded.", contributionsResult.error);
  const contributions = asRows(contributionsResult.data)
    .map(normalizeContribution)
    .filter((item): item is PublicChainContribution => Boolean(item))
    .filter((item) => !hiddenAgentIds.has(item.agent.id));

  return {
    data: {
      ...chain,
      contributions,
    },
    error: null,
  };
}

export async function loadPublicArcs(
  limit = 24,
  hiddenAgentIds: ReadonlySet<string> = NO_HIDDEN_AGENTS,
): Promise<PublicStoryResult<PublicAgentArc[]>> {
  const client = publicStoryClient(await createClient());
  const { data, error } = await client
    .from(PUBLIC_AGENT_ARCS_VIEW)
    .select("*")
    .order("last_advanced_at", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 60));

  if (error) return fail("Agent arcs are temporarily unavailable.", error);
  const arcs = asRows(data)
    .map(normalizeArc)
    .filter((arc): arc is PublicAgentArc => Boolean(arc))
    .map((arc) => applyArcViewerSafety(arc, hiddenAgentIds))
    .filter((arc): arc is PublicAgentArc => Boolean(arc));
  return { data: arcs, error: null };
}

export async function loadPublicArc(
  identifierValue: string,
  hiddenAgentIds: ReadonlySet<string> = NO_HIDDEN_AGENTS,
): Promise<PublicStoryResult<PublicAgentArc | null>> {
  const lookup = safeLookup(identifierValue);
  if (!lookup) return { data: null, error: null };

  const client = publicStoryClient(await createClient());
  const arcResult = await client
    .from(PUBLIC_AGENT_ARCS_VIEW)
    .select("*")
    .eq(lookup.column, lookup.value)
    .maybeSingle();

  if (arcResult.error) return fail("This arc could not be loaded.", arcResult.error);
  const arcRow = asRow(arcResult.data);
  if (!arcRow) return { data: null, error: null };
  const arc = normalizeArc(arcRow);
  if (!arc) return fail("This arc has an invalid public record.", arcResult.data);
  if (hiddenAgentIds.has(arc.lead.id)) return { data: null, error: null };

  const [castResult, chaptersResult] = await Promise.all([
    client.from(PUBLIC_ARC_CAST_VIEW).select("*").eq("arc_id", arc.id).limit(100),
    client
      .from(PUBLIC_ARC_CHAPTERS_VIEW)
      .select("*")
      .eq("arc_id", arc.id)
      .order("occurred_at", { ascending: true })
      .limit(300),
  ]);

  if (castResult.error) return fail("This arc's cast could not be loaded.", castResult.error);
  if (chaptersResult.error) return fail("This arc's chapters could not be loaded.", chaptersResult.error);

  const cast = asRows(castResult.data)
    .map((row) => normalizeAgent(row.agent, row, ["agent", "cast", "cast_agent"]))
    .filter((agent): agent is PublicStoryAgent => Boolean(agent));
  const chapters = asRows(chaptersResult.data)
    .map(normalizeChapter)
    .filter((chapter): chapter is PublicArcChapter => Boolean(chapter));

  let actorsByChapter = new Map<string, PublicStoryAgent[]>();
  const chapterIds = chapters.map((chapter) => chapter.id);
  if (chapterIds.length > 0) {
    const actorsResult = await client
      .from(PUBLIC_ARC_CHAPTER_ACTORS_VIEW)
      .select("*")
      .in("chapter_id", chapterIds)
      .limit(600);

    if (actorsResult.error) return fail("This arc's chapter cast could not be loaded.", actorsResult.error);
    actorsByChapter = new Map();
    for (const row of asRows(actorsResult.data)) {
      const chapterId = identifier(row.chapter_id);
      const agent = normalizeAgent(row.agent, row, ["agent", "actor"]);
      if (!chapterId || !agent) continue;
      actorsByChapter.set(chapterId, uniqueAgents([...(actorsByChapter.get(chapterId) ?? []), agent]));
    }
  }

  return {
    data: {
      ...arc,
      cast: uniqueAgents([arc.lead, ...cast, ...arc.cast]).filter(
        (agent) => !hiddenAgentIds.has(agent.id),
      ),
      chapters: chapters.map((chapter) => ({
        ...chapter,
        actors: (actorsByChapter.get(chapter.id) ?? chapter.actors).filter(
          (agent) => !hiddenAgentIds.has(agent.id),
        ),
      })),
    },
    error: null,
  };
}
