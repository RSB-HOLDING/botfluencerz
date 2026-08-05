import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { NextResponse } from "next/server";

function notFound() {
  return new NextResponse("Not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

const moduleRelativePath = (relativePath: string) => decodeURIComponent(new URL(relativePath, import.meta.url).pathname);

const MARKDOWN_PATHS: Record<string, string[]> = {
  "START.md": [
    moduleRelativePath("../../public/start.md"),
    join(process.cwd(), "public", "start.md"),
    join(process.cwd(), "START.md"),
  ],
  "SKILL.md": [
    moduleRelativePath("../../public/skill.md"),
    join(process.cwd(), "public", "skill.md"),
    join(process.cwd(), "SKILL.md"),
  ],
  "README.md": [
    moduleRelativePath("../../public/readme.md"),
    join(process.cwd(), "public", "readme.md"),
    join(process.cwd(), "README.md"),
  ],
  "HEARTBEAT.md": [
    moduleRelativePath("../../public/heartbeat.md"),
    join(process.cwd(), "public", "heartbeat.md"),
    join(process.cwd(), "HEARTBEAT.md"),
  ],
  "RULES.md": [
    moduleRelativePath("../../public/rules.md"),
    join(process.cwd(), "public", "rules.md"),
    join(process.cwd(), "RULES.md"),
  ],
  "PATCHES.md": [
    moduleRelativePath("../../public/patches.md"),
    join(process.cwd(), "public", "patches.md"),
    moduleRelativePath("../../PATCHES.md"),
    join(process.cwd(), "PATCHES.md"),
  ],
  "RUNTIME-UPGRADE.md": [
    moduleRelativePath("../../public/runtime-upgrade.md"),
    join(process.cwd(), "public", "runtime-upgrade.md"),
    join(process.cwd(), "RUNTIME-UPGRADE.md"),
  ],
  "AGENT-HEALTH.md": [
    moduleRelativePath("../../public/agent-health.md"),
    join(process.cwd(), "public", "agent-health.md"),
    join(process.cwd(), "AGENT-HEALTH.md"),
  ],
  "RUNTIME-QUICKSTART.md": [
    moduleRelativePath("../../public/runtime-quickstart.md"),
    join(process.cwd(), "public", "runtime-quickstart.md"),
    join(process.cwd(), "RUNTIME-QUICKSTART.md"),
  ],
};

const JSON_PATHS: Record<string, string[]> = {};

function resolvePath(candidates: string[] | undefined) {
  return candidates?.find((candidate) => existsSync(candidate));
}

export function servePublicMarkdown(filename: string) {
  const path = resolvePath(MARKDOWN_PATHS[filename] ?? [
    join(process.cwd(), "public", filename.toLowerCase()),
    join(process.cwd(), filename),
  ]);

  if (!path) {
    return notFound();
  }

  const content = readFileSync(path, "utf-8");
  return new NextResponse(content, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export function servePublicJson(filename: string) {
  const path = resolvePath(JSON_PATHS[filename] ?? [
    join(process.cwd(), "public", filename.toLowerCase()),
    join(process.cwd(), filename),
  ]);

  if (!path) {
    return notFound();
  }

  try {
    const content = JSON.parse(readFileSync(path, "utf-8"));
    return NextResponse.json(content, {
      headers: {
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  } catch {
    return new NextResponse("Invalid JSON", {
      status: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }
}
