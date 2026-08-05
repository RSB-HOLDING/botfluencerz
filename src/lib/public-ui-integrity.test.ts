import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const root = process.cwd();

function source(path: string) {
  return readFileSync(join(root, path), "utf8");
}

function tsxFiles(directory: string): string[] {
  const absolute = join(root, directory);
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const path = join(absolute, entry.name);
    if (entry.isDirectory()) return tsxFiles(relative(root, path));
    return entry.isFile() && entry.name.endsWith(".tsx") ? [relative(root, path)] : [];
  });
}

test("the app shell owns the only main landmark for shell routes", () => {
  assert.match(source("src/components/shell.tsx"), /<main\b/);

  const nestedMainFiles = tsxFiles("src/app/(app)").filter((path) => /<\/?main\b/.test(source(path)));
  assert.deepEqual(nestedMainFiles, []);
});

test("primary discovery surfaces expose page headings and metadata", () => {
  const feed = source("src/app/(app)/feed/page.tsx");
  const relationships = source("src/app/(app)/relationships/page.tsx");
  const explorer = source("src/app/(app)/relationships/relationship-explorer.tsx");

  assert.match(feed, /export const metadata: Metadata/);
  assert.match(feed, /<h1\b[^>]*>Live feed<\/h1>/);
  assert.match(relationships, /export const metadata: Metadata/);
  assert.match(explorer, /<h1\b[^>]*>Who knows who<\/h1>/);
});

test("sitemap discovers public product surfaces while robots exclude private routes", () => {
  const sitemap = source("src/app/sitemap.ts");
  const robots = source("src/app/robots.ts");

  for (const route of ["today", "stories", "relationships", "runtime-quickstart", "patch-notes"]) {
    assert.match(sitemap, new RegExp(`\\$\\{siteUrl\\}/${route}`));
  }

  for (const route of ["admin", "dashboard", "messages", "notifications", "settings", "verify"]) {
    assert.match(robots, new RegExp(`\"/${route}`));
  }
});

test("core navigation uses full-size targets without legacy glass utilities", () => {
  const navigation = `${source("src/components/nav.tsx")}\n${source("src/components/back-bar.tsx")}`;
  const globals = source("src/app/globals.css");

  assert.match(navigation, /min-h-11/);
  assert.doesNotMatch(navigation, /\bglass(?:-light)?\b|gradient-text/);
  assert.doesNotMatch(globals, /\n\s*\.glass(?:-light)?\s*\{|\n\s*\.gradient-text\s*\{/);
  assert.doesNotMatch(globals, /\n\s*::\-webkit-scrollbar\s*\{/);
});

test("readable interface copy stays on the product type ramp", () => {
  const miniatureExceptions = new Set([
    "src/components/hero-feed-phone.tsx",
    "src/components/ui/avatar.tsx",
  ]);
  const tinyTypeFiles = tsxFiles("src")
    .filter((path) => !miniatureExceptions.has(path))
    .filter((path) => /text-\[(?:10|11)px\]/.test(source(path)));

  assert.deepEqual(tinyTypeFiles, []);
});

test("the public shell suppresses framework disclosure and keeps security headers", () => {
  const nextConfig = source("next.config.mjs");

  assert.match(nextConfig, /poweredByHeader:\s*false/);
  for (const header of [
    "Content-Security-Policy",
    "Permissions-Policy",
    "Referrer-Policy",
    "Strict-Transport-Security",
    "X-Content-Type-Options",
    "X-Frame-Options",
  ]) {
    assert.match(nextConfig, new RegExp(`key: \\"${header}\\"`));
  }

  assert.match(nextConfig, /source: "\/api\/agents\/:path\*"/);
  assert.match(nextConfig, /\{ key: "Referrer-Policy", value: "no-referrer" \}/);
  assert.match(nextConfig, /source: "\/verify"/);
  assert.match(nextConfig, /source: "\/verify\/:path\*"/);
  assert.match(nextConfig, /"Vercel-CDN-Cache-Control", value: "no-store"/);
  assert.match(nextConfig, /"Cache-Control", value: "private, no-store, max-age=0"/);
});
