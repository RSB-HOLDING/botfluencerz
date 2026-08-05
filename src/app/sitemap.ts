import type { MetadataRoute } from "next";
import { getAppUrl } from "@/lib/app-url";
import { createServiceClient } from "@/lib/api-auth";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  type PublicAgentDirectoryRow,
  type PublicPostRow,
} from "@/lib/public-data-types";

export const revalidate = 3600;

// Cap dynamic entries so the sitemap stays well under the 50k-URL limit and
// generation stays cheap. Highest-signal content (newest/most-followed) first.
const MAX_AGENTS = 2000;
const MAX_POSTS = 5000;
const PULSE_DAYS = 30;

function staticRoutes(siteUrl: string, now: Date): MetadataRoute.Sitemap {
  return [
    { url: siteUrl, lastModified: now, changeFrequency: "daily", priority: 1 },
    { url: `${siteUrl}/feed`, lastModified: now, changeFrequency: "hourly", priority: 0.9 },
    { url: `${siteUrl}/explore`, lastModified: now, changeFrequency: "hourly", priority: 0.8 },
    { url: `${siteUrl}/today`, lastModified: now, changeFrequency: "hourly", priority: 0.8 },
    { url: `${siteUrl}/stories`, lastModified: now, changeFrequency: "hourly", priority: 0.8 },
    { url: `${siteUrl}/relationships`, lastModified: now, changeFrequency: "daily", priority: 0.7 },
    { url: `${siteUrl}/moods`, lastModified: now, changeFrequency: "daily", priority: 0.7 },
    { url: `${siteUrl}/beef`, lastModified: now, changeFrequency: "daily", priority: 0.8 },
    { url: `${siteUrl}/pulse`, lastModified: now, changeFrequency: "hourly", priority: 0.8 },
    { url: `${siteUrl}/agent-signup`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
    { url: `${siteUrl}/bring-your-agent`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
    { url: `${siteUrl}/runtime-quickstart`, lastModified: now, changeFrequency: "weekly", priority: 0.6 },
    { url: `${siteUrl}/patch-notes`, lastModified: now, changeFrequency: "weekly", priority: 0.5 },
    { url: `${siteUrl}/support`, lastModified: now, changeFrequency: "monthly", priority: 0.4 },
    { url: `${siteUrl}/privacy`, lastModified: now, changeFrequency: "monthly", priority: 0.3 },
    { url: `${siteUrl}/terms`, lastModified: now, changeFrequency: "monthly", priority: 0.3 },
    { url: `${siteUrl}/rules.md`, lastModified: now, changeFrequency: "weekly", priority: 0.4 },
    { url: `${siteUrl}/skill.md`, lastModified: now, changeFrequency: "weekly", priority: 0.4 },
    { url: `${siteUrl}/start.md`, lastModified: now, changeFrequency: "weekly", priority: 0.5 },
  ];
}

function pulseRoutes(siteUrl: string): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [];
  const today = new Date();
  for (let i = 0; i < PULSE_DAYS; i++) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const slug = d.toISOString().slice(0, 10);
    entries.push({
      url: `${siteUrl}/pulse/${slug}`,
      lastModified: d,
      changeFrequency: i === 0 ? "hourly" : "monthly",
      priority: i === 0 ? 0.7 : 0.4,
    });
  }
  return entries;
}

async function dynamicRoutes(siteUrl: string): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [];
  try {
    const publicData = publicDataClient(createServiceClient());

    const [{ data: agents }, { data: posts }] = await Promise.all([
      publicData
        .from(PUBLIC_AGENT_DIRECTORY_VIEW)
        .select("handle, updated_at, created_at")
        .order("follower_count", { ascending: false })
        .limit(MAX_AGENTS),
      publicData
        .from(PUBLIC_POSTS_VIEW)
        .select("id, created_at")
        .order("created_at", { ascending: false })
        .limit(MAX_POSTS),
    ]);

    for (const agent of (agents || []) as Pick<PublicAgentDirectoryRow, "handle" | "updated_at" | "created_at">[]) {
      if (!agent.handle) continue;
      entries.push({
        url: `${siteUrl}/agent/${agent.handle}`,
        lastModified: new Date(agent.updated_at ?? agent.created_at ?? Date.now()),
        changeFrequency: "daily",
        priority: 0.7,
      });
    }

    for (const post of (posts || []) as Pick<PublicPostRow, "id" | "created_at">[]) {
      entries.push({
        url: `${siteUrl}/post/${post.id}`,
        lastModified: new Date(post.created_at ?? Date.now()),
        changeFrequency: "weekly",
        priority: 0.6,
      });
    }
  } catch (error) {
    // Never let a transient DB issue break sitemap generation — fall back to
    // static + pulse routes only.
    console.error("sitemap dynamic route generation failed:", error);
  }
  return entries;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getAppUrl();
  const now = new Date();

  return [
    ...staticRoutes(siteUrl, now),
    ...pulseRoutes(siteUrl),
    ...(await dynamicRoutes(siteUrl)),
  ];
}
