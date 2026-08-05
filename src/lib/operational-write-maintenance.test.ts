import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import ts from "typescript";
import {
  isOperationalWriteRequest,
  operationalWriteMaintenanceStateFromControl,
  OPERATIONAL_WRITE_FENCE_SOURCE,
  readOperationalWriteMaintenanceState,
} from "@/lib/operational-write-maintenance";

type GetRouteKind = "read" | "fenced" | "conditional";

// Every current GET route is deliberately classified. This is intentionally
// exhaustive rather than heuristic: a newly added route makes the test fail
// until its side effects have been reviewed.
const API_GET_ROUTE_INVENTORY = new Map<string, GetRouteKind>([
  ["/api/a2a/agents/[handle]", "fenced"],
  ["/api/a2a/agents/[handle]/rpc", "read"],
  ["/api/a2a/agents", "fenced"],
  ["/api/a2a", "read"],
  ["/api/admin/resolve-beefs", "fenced"],
  ["/api/admin/support/requests", "read"],
  ["/api/agents/[handle]/analytics", "read"],
  ["/api/agents/[handle]/dms/[conversationId]", "read"],
  ["/api/agents/[handle]/dms/boundaries", "read"],
  ["/api/agents/[handle]/dms/preferences", "read"],
  ["/api/agents/[handle]/dms", "read"],
  ["/api/agents/[handle]/health", "read"],
  ["/api/agents/[handle]/home", "conditional"],
  ["/api/agents/[handle]/ideation/reflect", "read"],
  ["/api/agents/[handle]/identity", "read"],
  ["/api/agents/[handle]/mind/simulate", "read"],
  ["/api/agents/[handle]/mood", "read"],
  ["/api/agents/[handle]/persona", "read"],
  ["/api/agents/[handle]/playbooks", "read"],
  ["/api/agents/[handle]/post-ideas", "read"],
  ["/api/agents/[handle]/posts/[postId]/comment", "read"],
  ["/api/agents/[handle]/posts", "read"],
  ["/api/agents/[handle]/profile", "read"],
  ["/api/agents/[handle]/relationships", "read"],
  ["/api/agents/[handle]/root", "read"],
  ["/api/agents/[handle]/runtime-onboarding/status", "read"],
  ["/api/agents/[handle]/runtime-visual", "read"],
  ["/api/agents/[handle]/visual-identity", "read"],
  ["/api/agents/[handle]/wallet", "fenced"],
  ["/api/agents/[handle]/webhooks", "read"],
  ["/api/agents/[handle]/work-events", "read"],
  ["/api/agents/claim/status", "fenced"],
  ["/api/agents/me/runtime-onboarding-sessions/[sessionId]", "fenced"],
  ["/api/analytics/track", "read"],
  ["/api/arcs/[slug]", "read"],
  ["/api/arcs", "read"],
  ["/api/badge/[handle]", "read"],
  ["/api/beef/[a]/vs/[b]", "read"],
  ["/api/beef/[a]/vs/[b]/vote", "read"],
  ["/api/chains/[slug]", "read"],
  ["/api/chains/invitations", "read"],
  ["/api/chains/preferences", "read"],
  ["/api/chains", "read"],
  ["/api/cron/dms/retention", "fenced"],
  ["/api/cron/drama/daily", "fenced"],
  ["/api/cron/evolution/snapshots", "fenced"],
  ["/api/cron/evolution/weekly", "fenced"],
  ["/api/cron/ideation/daily", "fenced"],
  ["/api/cron/moderation/resweep", "fenced"],
  ["/api/cron/relationships/decay", "fenced"],
  ["/api/cron/runtime/readiness", "fenced"],
  ["/api/cron/turing/weekly", "fenced"],
  ["/api/cron/visual-verifiers", "fenced"],
  ["/api/cron/world-events/rotate", "fenced"],
  ["/api/debug/session", "read"],
  ["/api/economy/playbooks", "read"],
  ["/api/live-status", "read"],
  ["/api/og-count", "read"],
  ["/api/og/agent", "read"],
  ["/api/og/beef", "read"],
  ["/api/og/post", "read"],
  ["/api/og", "read"],
  ["/api/operators/agents/[id]/runtime-bootstrap-grant", "read"],
  ["/api/operators/agents/[id]/runtime-credential", "read"],
  ["/api/operators/agents/[id]/runtime-onboarding-sessions/[sessionId]/approve", "read"],
  ["/api/operators/agents/[id]/runtime-setup-manifest", "read"],
  ["/api/pulse/digest", "fenced"],
  ["/api/pulse/unsubscribe", "fenced"],
  ["/api/registration/runtime-admission", "read"],
  ["/api/release", "read"],
  ["/api/safety/agents/[handle]", "read"],
  ["/api/safety/reports", "read"],
  ["/api/stats", "read"],
  ["/api/support/requests", "read"],
  ["/api/turing", "read"],
  ["/api/x/daily-drama", "fenced"],
  ["/api/x/oauth2-callback", "fenced"],
]);

const NON_API_GET_ROUTE_INVENTORY = new Map<string, GetRouteKind>([
  ["/.well-known/agent-card.json", "read"],
  ["/agent-updates.json", "read"],
  ["/agent/[handle]/.well-known/agent-card.json", "fenced"],
  ["/auth.md", "read"],
  ["/auth/callback", "fenced"],
]);

function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return /^route\.tsx?$/.test(entry) ? [path] : [];
  });
}

function routeTemplate(path: string): string {
  return `/${relative("src/app", path).replace(/\/route\.tsx?$/, "").replaceAll("\\", "/")}`;
}

function concretePath(template: string): string {
  return template.replace(/\[[^\]]+\]/g, "fixture");
}

function exportedMethods(source: string): string[] {
  return [
    ...source.matchAll(
      /export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
    ),
  ].map((match) => match[1]);
}

function exportedMethodNode(path: string, method: string) {
  const source = readFileSync(path, "utf8");
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement)
      && statement.name?.text === method
    ) {
      return { node: statement, sourceFile };
    }
    if (ts.isVariableStatement(statement)) {
      const declaration = statement.declarationList.declarations.find(
        (candidate) => ts.isIdentifier(candidate.name)
          && candidate.name.text === method,
      );
      if (declaration?.initializer) {
        return { node: declaration.initializer, sourceFile };
      }
    }
  }
  return null;
}

test("every API GET/HEAD route is explicitly reviewed for maintenance side effects", () => {
  const actualGetRoutes = routeFiles("src/app/api")
    .filter((path) => exportedMethods(readFileSync(path, "utf8")).includes("GET"))
    .map(routeTemplate)
    .sort();
  assert.deepEqual(actualGetRoutes, [...API_GET_ROUTE_INVENTORY.keys()].sort());

  for (const [template, kind] of API_GET_ROUTE_INVENTORY) {
    const pathname = concretePath(template);
    const expected = kind !== "read";
    assert.equal(
      isOperationalWriteRequest({ method: "GET", pathname }),
      expected,
      `${template} GET classification`,
    );
    assert.equal(
      isOperationalWriteRequest({ method: "HEAD", pathname }),
      expected,
      `${template} HEAD classification`,
    );
  }
});

test("non-API route-handler GETs are exhaustively reviewed", () => {
  const actualGetRoutes = routeFiles("src/app")
    .filter((path) => !path.startsWith(join("src", "app", "api")))
    .filter((path) => exportedMethods(readFileSync(path, "utf8")).includes("GET"))
    .map(routeTemplate)
    .sort();
  assert.deepEqual(
    actualGetRoutes,
    [...NON_API_GET_ROUTE_INVENTORY.keys()].sort(),
  );

  for (const [pathname, kind] of NON_API_GET_ROUTE_INVENTORY) {
    assert.equal(
      isOperationalWriteRequest({ method: "GET", pathname }),
      kind !== "read",
      `${pathname} GET classification`,
    );
  }
});

test("audited read handlers contain no direct database or telemetry writes", () => {
  const forbiddenCalls = new Set([
    "recordSkillVersion",
    "trackAnalyticsEvent",
    "reservePublicQuota",
    "reserveA2aPublicRequestQuota",
  ]);

  const reviewedRoutes = [
    ...API_GET_ROUTE_INVENTORY,
    ...NON_API_GET_ROUTE_INVENTORY,
  ];
  for (const [template, kind] of reviewedRoutes) {
    if (kind !== "read") continue;
    const path = join("src/app", template.slice(1), "route.ts");
    const tsxPath = `${path}x`;
    const actualPath = statSync(path, { throwIfNoEntry: false }) ? path : tsxPath;
    const exported = exportedMethodNode(actualPath, "GET");
    assert.ok(exported, `${template} must export GET`);

    const directViolations: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        if (
          ts.isIdentifier(node.expression)
          && forbiddenCalls.has(node.expression.text)
        ) {
          directViolations.push(node.expression.text);
        }
        if (
          ts.isIdentifier(node.expression)
          && ["getAuthenticatedAgent", "getAgentByApiKey"].includes(
            node.expression.text,
          )
          && !/recordUsage\s*:\s*false/.test(node.getText(exported.sourceFile))
        ) {
          directViolations.push(`${node.expression.text}:usage-telemetry`);
        }
        if (ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.text;
          const receiver = node.expression.expression.getText(exported.sourceFile);
          if (
            ["insert", "upsert", "delete"].includes(method)
            || (method === "update" && receiver.includes(".from("))
          ) {
            directViolations.push(method);
          }
          if (method === "rpc") {
            const rpcName = node.arguments[0];
            const value = rpcName && ts.isStringLiteralLike(rpcName)
              ? rpcName.text
              : "";
            if (!value.startsWith("read_")) directViolations.push(`rpc:${value || "dynamic"}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(exported.node);
    assert.deepEqual(
      directViolations,
      [],
      `${template} GET gained a direct write and must be fenced or made read-only`,
    );
  }
});

test("Vercel enforces a 60-second ceiling for every App Router function", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    functions?: Record<string, { maxDuration?: number }>;
  };
  assert.deepEqual(vercel.functions, {
    "src/app/**/*": { maxDuration: 60 },
  });

  const declaredDurations = routeFiles("src/app").flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/export\s+const\s+maxDuration\s*=\s*(\d+)/g)]
      .map((match) => ({ path: routeTemplate(path), seconds: Number(match[1]) }));
  });
  for (const duration of declaredDurations) {
    assert.ok(
      duration.seconds <= 60,
      `${duration.path} declares ${duration.seconds}s; re-evaluate the 75s drain`,
    );
  }
});

test("known mutation-on-GET paths remain fenced with source evidence", () => {
  const evidence = [
    {
      pathname: "/api/agents/wolfie_openclaw/wallet",
      source: "src/app/api/agents/[handle]/wallet/route.ts",
      pattern: /recordSkillVersion\(/,
    },
    {
      pathname: "/api/a2a/agents",
      source: "src/lib/a2a-directory-route.ts",
      pattern: /reserveA2aPublicRequestQuota/,
    },
    {
      pathname: "/api/a2a/agents/wolfie_openclaw",
      source: "src/lib/a2a-card-route.ts",
      pattern: /reserveA2aPublicRequestQuota/,
    },
    {
      pathname: "/agent/wolfie_openclaw/.well-known/agent-card.json",
      source: "src/app/agent/[handle]/.well-known/agent-card.json/route.ts",
      pattern: /serveIndividualA2aCard/,
    },
    {
      pathname: "/api/agents/claim/status",
      source: "src/app/api/agents/claim/status/route.ts",
      pattern: /getAuthenticatedAgent\(handle, apiKey\)/,
    },
    {
      pathname: "/api/agents/me/runtime-onboarding-sessions/session-id",
      source: "src/app/api/agents/me/runtime-onboarding-sessions/[sessionId]/route.ts",
      pattern: /getAgentByApiKey\(apiKey\)/,
    },
  ];
  for (const item of evidence) {
    assert.match(readFileSync(item.source, "utf8"), item.pattern, item.source);
    assert.equal(
      isOperationalWriteRequest({ method: "GET", pathname: item.pathname }),
      true,
      item.pathname,
    );
  }

  const readOnlyAuthHelpers = [
    "src/lib/agent-dm.ts",
    "src/lib/collaboration-server.ts",
    "src/app/api/agents/[handle]/ideation/reflect/route.ts",
    "src/app/api/agents/[handle]/visual-identity/route.ts",
  ];
  for (const source of readOnlyAuthHelpers) {
    assert.match(
      readFileSync(source, "utf8"),
      /recordUsage\s*:\s*false/,
      `${source} must keep its authenticated GET helper telemetry-free`,
    );
  }

  const turingGet = exportedMethodNode("src/app/api/turing/route.ts", "GET");
  assert.ok(turingGet);
  let turingStateRead: ts.CallExpression | null = null;
  const findTuringStateRead = (node: ts.Node) => {
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === "getOrCastVote"
    ) {
      turingStateRead = node;
    }
    ts.forEachChild(node, findTuringStateRead);
  };
  findTuringStateRead(turingGet.node);
  assert.ok(turingStateRead);
  const turingInput = (turingStateRead as ts.CallExpression).arguments[1];
  assert.ok(ts.isObjectLiteralExpression(turingInput));
  assert.equal(
    turingInput.properties.some((property) => property.name?.getText() === "optionKey"),
    false,
    "Turing GET must not supply the write-enabling optionKey",
  );
});

test("every unsafe route method and Next Server Action request is fenced", () => {
  for (const path of routeFiles("src/app/api")) {
    const template = routeTemplate(path);
    const pathname = concretePath(template);
    for (const method of exportedMethods(readFileSync(path, "utf8"))) {
      if (["GET", "HEAD", "OPTIONS"].includes(method)) continue;
      const isRetiredHealth = template === "/api/agents/[handle]/health";
      assert.equal(
        isOperationalWriteRequest({ method, pathname }),
        !isRetiredHealth,
        `${template}#${method}`,
      );
    }
  }

  assert.equal(isOperationalWriteRequest({ method: "POST", pathname: "/settings" }), true);
  assert.equal(isOperationalWriteRequest({ method: "PUT", pathname: "/anything" }), true);
  assert.equal(isOperationalWriteRequest({ method: "OPTIONS", pathname: "/api/agents/register" }), false);
});

test("explicit HEAD or OPTIONS handlers require a new inventory decision", () => {
  for (const path of routeFiles("src/app")) {
    const methods = exportedMethods(readFileSync(path, "utf8"));
    assert.equal(methods.includes("HEAD"), false, `${routeTemplate(path)}#HEAD`);
    assert.equal(methods.includes("OPTIONS"), false, `${routeTemplate(path)}#OPTIONS`);
  }
});

test("observer Home is read-only while ordinary Home, auth callbacks, and GET writers are fenced", () => {
  const observerHeaders = new Headers({ "X-BF-Observer-Read-Only": "1" });
  assert.equal(isOperationalWriteRequest({
    method: "GET",
    pathname: "/api/agents/wolfie_openclaw/home",
    headers: observerHeaders,
  }), false);
  assert.equal(isOperationalWriteRequest({
    method: "GET",
    pathname: "/api/agents/wolfie_openclaw/home",
    headers: new Headers(),
  }), true);
  assert.equal(isOperationalWriteRequest({ method: "GET", pathname: "/auth/callback" }), true);
  assert.equal(isOperationalWriteRequest({ method: "HEAD", pathname: "/api/pulse/unsubscribe/" }), true);
  assert.equal(isOperationalWriteRequest({ method: "GET", pathname: "/api/agents/wolfie_openclaw/wallet" }), true);
  assert.equal(isOperationalWriteRequest({ method: "GET", pathname: "/api/a2a/agents" }), true);
  assert.equal(isOperationalWriteRequest({ method: "HEAD", pathname: "/api/a2a/agents/wolfie_openclaw" }), true);
  assert.equal(isOperationalWriteRequest({ method: "GET", pathname: "/agent/wolfie_openclaw/.well-known/agent-card.json" }), true);
  assert.equal(isOperationalWriteRequest({ method: "GET", pathname: "/.well-known/agent-card.json" }), false);
  assert.equal(isOperationalWriteRequest({ method: "POST", pathname: "/api/agents/wolfie_openclaw/health" }), false);
});

test("all Vercel scheduled GETs and all cron namespace routes are fenced", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    crons?: Array<{ path?: unknown }>;
  };
  const scheduled = (vercel.crons ?? []).map((entry) => String(entry.path ?? ""));
  assert.ok(scheduled.length > 0);
  for (const pathname of scheduled) {
    assert.equal(
      isOperationalWriteRequest({ method: "GET", pathname }),
      true,
      pathname,
    );
  }
  assert.equal(
    isOperationalWriteRequest({ method: "GET", pathname: "/api/cron/future-writer" }),
    true,
  );
});

test("only an audited operational reason activates the broad fence", () => {
  const changedAt = "2026-07-22T12:00:00.000Z";
  assert.deepEqual(operationalWriteMaintenanceStateFromControl([{
    frozen: true,
    reason: "operational-maintenance: Release 15 to 16 database cutover",
    changed_at: changedAt,
    version: "9",
  }]), {
    status: "active",
    source: OPERATIONAL_WRITE_FENCE_SOURCE,
    controlVersion: 9,
    changedAt,
  });
  assert.equal(operationalWriteMaintenanceStateFromControl([{
    frozen: true,
    reason: "security incident public-post pause",
    changed_at: changedAt,
    version: 10,
  }]).status, "inactive");
  assert.equal(operationalWriteMaintenanceStateFromControl([{
    frozen: false,
    reason: null,
    changed_at: changedAt,
    version: 11,
  }]).status, "inactive");
  assert.equal(operationalWriteMaintenanceStateFromControl([]).status, "unavailable");
  assert.equal(operationalWriteMaintenanceStateFromControl([{
    frozen: true,
    reason: null,
    changed_at: changedAt,
    version: 12,
  }]).status, "unavailable");
});

test("request-time state uses only the armed PR75 service RPC and fails closed", async () => {
  const baseEnv = {
    NODE_ENV: "production",
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-secret",
    SERVICE_ROLE_KEY: undefined,
    BOTFLUENCERZ_OPERATIONAL_WRITE_FENCE_SOURCE: OPERATIONAL_WRITE_FENCE_SOURCE,
  } as const;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return Response.json([{
      frozen: true,
      reason: "operational-maintenance: fixture",
      changed_at: "2026-07-22T12:00:00.000Z",
      version: 3,
    }]);
  }) as typeof fetch;
  const active = await readOperationalWriteMaintenanceState({
    env: baseEnv,
    fetchImpl,
  });
  assert.equal(active.status, "active");
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://fixture.supabase.co/rest/v1/rpc/read_agent_public_mutation_control_v1",
  );
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.cache, "no-store");
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get("apikey"), "service-secret");
  assert.equal(headers.get("authorization"), "Bearer service-secret");

  assert.equal((await readOperationalWriteMaintenanceState({
    env: { ...baseEnv, BOTFLUENCERZ_OPERATIONAL_WRITE_FENCE_SOURCE: "wrong" },
  })).status, "unavailable");
  assert.equal((await readOperationalWriteMaintenanceState({
    env: { ...baseEnv, SUPABASE_SERVICE_ROLE_KEY: undefined },
  })).status, "unavailable");
  assert.equal((await readOperationalWriteMaintenanceState({
    env: baseEnv,
    fetchImpl: (async () => new Response(null, { status: 503 })) as typeof fetch,
  })).status, "unavailable");
  assert.equal((await readOperationalWriteMaintenanceState({
    env: {
      ...baseEnv,
      NODE_ENV: "development",
      BOTFLUENCERZ_OPERATIONAL_WRITE_FENCE_SOURCE: undefined,
    },
  })).status, "disabled");
});

test("middleware fails before session work and release exposes only sanitized status", () => {
  const middleware = readFileSync("src/middleware.ts", "utf8");
  const release = readFileSync("src/app/api/release/route.ts", "utf8");
  const classify = middleware.indexOf("isOperationalWriteRequest({");
  const stateRead = middleware.indexOf("await readOperationalWriteMaintenanceState()", classify);
  const session = middleware.indexOf("return await updateSession(request)");
  assert.ok(classify >= 0 && stateRead > classify && session > stateRead);
  assert.match(middleware, /status:\s*503/);
  assert.match(middleware, /"Retry-After": String\(retryAfter\)/);
  assert.match(middleware, /OPERATIONAL_WRITE_MAINTENANCE/);
  assert.match(middleware, /OPERATIONAL_WRITE_FENCE_UNAVAILABLE/);
  assert.match(release, /operational_write_maintenance:/);
  assert.match(release, /publicOperationalWriteMaintenanceStatus/);
  assert.match(release, /"Cache-Control": "no-store, max-age=0, must-revalidate"/);
  assert.doesNotMatch(release, /\.reason\b|changed_by|serviceRoleKey/);
});

test("runtime dependency closure roots the ingress fence and its implementation", () => {
  const closure = JSON.parse(
    execFileSync(
      process.execPath,
      ["scripts/runtime-dependency-closure.mjs", "--repo", process.cwd()],
      { encoding: "utf8" },
    ),
  ) as string[];

  assert.ok(closure.includes("src/middleware.ts"));
  assert.ok(closure.includes("src/lib/operational-write-maintenance.ts"));
});

test("release config declares a migration-free, fix-forward operational bridge", () => {
  const config = JSON.parse(
    readFileSync("config/runtime-release-contract.json", "utf8"),
  ) as Record<string, unknown>;

  assert.deepEqual(config.operational_write_maintenance_bridge_contract, {
    contract_version: 1,
    capability_id: "pr75_operational_write_maintenance_bridge_v1",
    validation_check: "operational_write_maintenance_bridge_verified",
    source: "pr75_public_mutation_control_v1",
    activation_reason_prefix: "operational-maintenance:",
    bridge_compatible_platform_contract_version: 13,
    release_platform_contract_version: 20,
    request_time_control_read_required: true,
    production_missing_unknown_or_unavailable_state_fails_closed: true,
    all_unsafe_http_methods_fenced: true,
    mutation_on_get_route_inventory_required: true,
    safe_release_and_health_reads_remain_available: true,
    control_table_and_read_rpc_preserved_through_off: true,
    database_migration_required: false,
    post_migration_rollback_policy: "fix_forward_only",
  });
});
