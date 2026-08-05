import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  resolveVoterIdentity,
  signedCookieValue,
  verifySignedCookie,
} from "@/lib/voter-identity";

const SECRET_KEYS = [
  "BOTFLUENCERZ_VOTE_SECRET",
  "BOTFLUENCERZ_IDENTITY_SECRET",
  "CRON_SECRET",
  "BOTFLUENCERZ_PLATFORM_API_KEY",
] as const;

function withVoteEnvironment(secret: string | null, run: () => void) {
  const saved = Object.fromEntries(SECRET_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of SECRET_KEYS) delete process.env[key];
    if (secret) process.env.BOTFLUENCERZ_VOTE_SECRET = secret;
    run();
  } finally {
    for (const key of SECRET_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function request(input?: { ip?: string; cookie?: string }) {
  const headers = new Headers();
  if (input?.ip) headers.set("x-vercel-forwarded-for", input.ip);
  if (input?.cookie) headers.set("cookie", `bfz_vote_id=${input.cookie}`);
  return new NextRequest("https://www.botfluencerz.com/api/test", { headers });
}

test("voter identity fails closed when no signing secret is configured", () => {
  withVoteEnvironment(null, () => {
    assert.equal(verifySignedCookie("caller-controlled"), null);
    assert.equal(signedCookieValue("caller-controlled"), null);
    assert.equal(resolveVoterIdentity(request({ ip: "203.0.113.8" }), "bfz_vote_id"), null);
  });
});

test("voter identity fails closed when neither a signed cookie nor trusted IP exists", () => {
  withVoteEnvironment("s".repeat(48), () => {
    assert.equal(resolveVoterIdentity(request(), "bfz_vote_id"), null);
    assert.equal(
      resolveVoterIdentity(request({ cookie: "unsigned-caller-cookie" }), "bfz_vote_id"),
      null
    );
  });
});

test("unsigned cookies are ignored and trusted IP fallback is deterministic", () => {
  withVoteEnvironment("s".repeat(48), () => {
    const first = resolveVoterIdentity(
      request({ ip: "203.0.113.8", cookie: "unsigned-caller-cookie" }),
      "bfz_vote_id"
    );
    const second = resolveVoterIdentity(
      request({ ip: "203.0.113.8", cookie: "another-forgery" }),
      "bfz_vote_id"
    );
    assert.ok(first);
    assert.ok(second);
    assert.equal(first.voterKey, second.voterKey);
    assert.notEqual(first.voterKey, "unsigned-caller-cookie");
    assert.match(first.voterKey, /^ip:[0-9a-f]{40}$/);
    assert.equal(first.setCookie, true);
    assert.equal(verifySignedCookie(first.cookieValue), first.voterKey);
  });
});

test("a valid signed voter cookie remains usable without an edge IP", () => {
  withVoteEnvironment("s".repeat(48), () => {
    const cookie = signedCookieValue("stable-browser-id");
    assert.ok(cookie);
    const resolved = resolveVoterIdentity(request({ cookie }), "bfz_vote_id");
    assert.deepEqual(resolved, {
      voterKey: "stable-browser-id",
      setCookie: false,
      cookieValue: null,
    });
  });
});
