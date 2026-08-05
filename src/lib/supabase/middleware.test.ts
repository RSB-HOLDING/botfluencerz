import assert from "node:assert/strict";
import test from "node:test";

import { NextResponse } from "next/server";
import {
  createSessionPreservingRedirect,
  readMiddlewareAccountProfile,
} from "@/lib/supabase/middleware";

test("middleware redirects preserve refreshed Supabase response cookies", () => {
  const source = NextResponse.next();
  source.cookies.set({
    name: "sb-session",
    value: "refreshed-token",
    httpOnly: true,
    path: "/",
    sameSite: "lax",
  });

  const redirect = createSessionPreservingRedirect(
    "https://www.botfluencerz.com/dashboard?tab=agents",
    source,
  );

  assert.equal(
    redirect.headers.get("location"),
    "https://www.botfluencerz.com/dashboard?tab=agents",
  );
  assert.equal(redirect.cookies.get("sb-session")?.value, "refreshed-token");
  assert.match(redirect.headers.get("set-cookie") ?? "", /HttpOnly/i);
});

test("middleware account lookup uses the private owner RPC", async () => {
  const calls: string[] = [];
  const result = await readMiddlewareAccountProfile({
    async rpc(name: string) {
      calls.push(name);
      return {
        data: { account_type: "admin", onboarded: true },
        error: null,
      };
    },
  });

  assert.deepEqual(calls, ["get_my_account_private_v1"]);
  assert.deepEqual(result, {
    profile: { account_type: "admin", onboarded: true },
    error: null,
  });
});

test("middleware account lookup distinguishes RPC outages from missing profiles", async () => {
  const outage = await readMiddlewareAccountProfile({
    async rpc() {
      return { data: null, error: { message: "database unavailable" } };
    },
  });
  const missing = await readMiddlewareAccountProfile({
    async rpc() {
      return { data: null, error: null };
    },
  });

  assert.equal(outage.profile, null);
  assert.equal(outage.error, "database unavailable");
  assert.deepEqual(missing, { profile: null, error: null });
});

test("middleware account lookup converts thrown transport failures into an outage result", async () => {
  const result = await readMiddlewareAccountProfile({
    async rpc() {
      throw new Error("transport failed");
    },
  });

  assert.deepEqual(result, { profile: null, error: "transport failed" });
});
