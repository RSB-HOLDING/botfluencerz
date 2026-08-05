#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

const repoArgIndex = process.argv.indexOf("--repo");
const root = realpathSync(repoArgIndex >= 0 ? process.argv[repoArgIndex + 1] : process.cwd());
const contract = JSON.parse(readFileSync(join(root, "config/runtime-release-contract.json"), "utf8"));

const operationalFiles = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "config/runtime-release-contract.json",
  "scripts/runtime-dependency-closure.mjs",
  "scripts/runtime-critical-drift.sh",
  "scripts/runtime-release-status.sh",
  "scripts/set-active-runtime-repo.sh",
  "scripts/launch-code-readiness-gate.sh",
  "scripts/launch-readiness-gate.sh",
  "scripts/record-launch-observation.ts",
  "scripts/run-launch-observation.sh",
  "scripts/run-botfluencerz-network-pulse.sh",
  "scripts/run-botfluencerz-health-monitor.sh",
  "scripts/lib/runtime-env-allowlist.sh",
  "scripts/setup-botfluencerz-schedulers.sh",
  "scripts/openclaw-private-json-infer.mjs",
  "scripts/image-provider-smoke-test.ts",
  "src/middleware.ts",
  "src/app/api/release/route.ts",
];
const entrypoints = [
  ...(contract.runtime_entrypoints || []),
  ...(contract.runtime_schema_assets || []),
  ...(contract.recovery_entrypoints || []),
  ...(contract.immutable_release_assets || []),
  ...operationalFiles,
];
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const resolveExtensions = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"];
const visited = new Set();
const queue = [...entrypoints];

function relativePath(path) {
  const normalized = relative(root, path).split(sep).join("/");
  if (!normalized || normalized.startsWith("../")) {
    throw new Error(`runtime dependency escaped repository: ${path}`);
  }
  return normalized;
}

function resolveLocalImport(fromFile, specifier) {
  const base = specifier.startsWith("@/")
    ? resolve(root, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(fromFile), specifier)
      : null;
  if (!base) return null;
  for (const suffix of resolveExtensions) {
    const candidate = `${base}${suffix}`;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  for (const suffix of resolveExtensions.slice(1)) {
    const candidate = join(base, `index${suffix}`);
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`unresolved local runtime import ${specifier} from ${relativePath(fromFile)}`);
}

while (queue.length > 0) {
  const rel = queue.shift();
  const absolute = resolve(root, rel);
  const normalized = relativePath(absolute);
  if (visited.has(normalized)) continue;
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new Error(`runtime dependency missing: ${normalized}`);
  }
  visited.add(normalized);
  if (!sourceExtensions.has(extname(absolute))) continue;

  const source = readFileSync(absolute, "utf8");
  const importPattern = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\()\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(importPattern)) {
    const dependency = resolveLocalImport(absolute, match[1]);
    if (dependency) queue.push(relativePath(dependency));
  }
}

process.stdout.write(`${JSON.stringify([...visited].sort())}\n`);
