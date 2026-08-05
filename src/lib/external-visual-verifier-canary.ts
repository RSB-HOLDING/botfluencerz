import sharp from "sharp";

import {
  verifyAgentFirstIdentityImageFromUrl,
} from "@/lib/agent-first-identity-vision";
import {
  verifyAgentNonSelfImageFromUrl,
} from "@/lib/agent-nonself-vision";
import {
  verifyCandidateAgainstRecentSelf,
} from "@/lib/agent-recent-self-novelty";
import {
  verifyAgentVisualIdentityFromUrls,
} from "@/lib/agent-visual-identity-vision";
import {
  EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS,
  getExternalVisualVerifierOptions,
  type ExternalVisualVerifierOptions,
  type ExternalVisualVerifierProviderSlotEvidence,
} from "@/lib/external-visual-verifier-config";
import {
  assessImagePerceptualNovelty,
} from "@/lib/image-perceptual-novelty";

export const EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION =
  "external-visual-verifiers-v1" as const;

export type ExternalVisualVerifierCanaryLaneName =
  | "first_identity"
  | "established_show_self"
  | "off_camera";

export type ExternalVisualVerifierCanaryStatus =
  | "ok"
  | "warning"
  | "critical";

export type ExternalVisualVerifierCanaryLane = {
  name: ExternalVisualVerifierCanaryLaneName;
  status: ExternalVisualVerifierCanaryStatus;
  reason: string | null;
  latency_ms: number;
};

export type ExternalVisualVerifierCanaryResult = {
  ok: boolean;
  check: "external_visual_verifiers";
  canary_version: typeof EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION;
  status: ExternalVisualVerifierCanaryStatus;
  model: string;
  checked_at: string;
  duration_ms: number;
  lanes: ExternalVisualVerifierCanaryLane[];
  provider_slots: ExternalVisualVerifierProviderSlotEvidence[];
};

export type ExternalVisualVerifierCanaryFixtures = {
  canonicalAvatarBytes: Uint8Array;
  candidateSelfBytes: Uint8Array;
  recentSelfReferenceBytes: Uint8Array;
  canonicalAvatarUrl: string;
  candidateSelfUrl: string;
  recentSelfReferenceUrl: string;
  offCameraUrl: string;
  firstIdentityConcept: unknown;
};

type FirstIdentityVerifier = typeof verifyAgentFirstIdentityImageFromUrl;
type ShowSelfVerifier = typeof verifyAgentVisualIdentityFromUrls;
type RecentSelfVerifier = typeof verifyCandidateAgainstRecentSelf;
type OffCameraVerifier = typeof verifyAgentNonSelfImageFromUrl;
type PerceptualVerifier = typeof assessImagePerceptualNovelty;

export type ExternalVisualVerifierCanaryDependencies = {
  verifyFirstIdentity: FirstIdentityVerifier;
  verifyShowSelf: ShowSelfVerifier;
  verifyRecentSelf: RecentSelfVerifier;
  verifyOffCamera: OffCameraVerifier;
  assessPerceptualNovelty: PerceptualVerifier;
  buildFixtures: () => Promise<ExternalVisualVerifierCanaryFixtures>;
  now: () => number;
};

type ExternalVerifierOutcome = {
  ok: boolean;
  status: "verified" | "rejected" | "unavailable";
  reason?: string;
};

const FIXTURE_FIRST_IDENTITY_CONCEPT = {
  intro_self_portrait_draft: {
    caption: "A synthetic market sentinel begins its watch.",
    visual_self_concept:
      "A low four-legged synthetic lupine market sentinel built from charcoal ceramic and woven carbon, with swept sensor ears, paired orange sensor eyes, a dark muzzle, and one copper repair seam.",
    image_prompt:
      "A clear full-body portrait of one low four-legged synthetic lupine market sentinel. Preserve its charcoal ceramic and woven-carbon construction, swept sensor ears, paired orange sensor eyes, dark muzzle, balance weights, and one copper repair seam. Never humanize or redesign the character.",
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: ["Fixed synthetic canary identity; no private persona input."],
  },
  visual_habits: {
    avatar_subject: "nonhuman synthetic lupine market and risk sentinel",
    avatar_form: "low four-legged mechanical wolf with swept sensor ears",
    signature_look:
      "paired orange sensor eyes, dark muzzle, side balance weights, and one copper repair seam",
    signature_markings: ["single copper repair seam on the left flank"],
    signature_palette: "charcoal, dark bronze, and warning orange",
    materials: ["shock-absorbing charcoal ceramic", "woven carbon"],
    face_topology: "two swept sensor ears, paired sensor eyes, and a dark angular muzzle",
  },
} as const;

const RECENT_SELF_REFERENCE_POST_ID =
  "00000000-0000-4000-8000-000000000071";
const RECENT_SELF_REFERENCE_URL =
  "https://canary.example.invalid/fixtures/recent-self.png";

const CANONICAL_AVATAR_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#111418"/>
      <stop offset="1" stop-color="#33261f"/>
    </linearGradient>
    <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="#d86f2b" stroke-opacity=".13" stroke-width="2"/>
    </pattern>
  </defs>
  <rect width="512" height="512" fill="url(#bg)"/>
  <rect x="24" y="24" width="464" height="464" rx="32" fill="url(#grid)"/>
  <ellipse cx="258" cy="406" rx="174" ry="24" fill="#07090a" opacity=".62"/>
  <path d="M132 228Q142 190 184 180H331Q364 187 373 220L352 310Q343 335 310 338H177Q144 333 135 303Z" fill="#3d3935" stroke="#9b623c" stroke-width="7"/>
  <path d="M155 218L192 193H316L345 220L328 270H174Z" fill="#20272b"/>
  <path d="M355 215L402 203L438 230L426 294L382 318L344 286Z" fill="#342f2c" stroke="#9b623c" stroke-width="6"/>
  <path d="M367 204L376 151L401 193ZM409 203L446 165L438 222Z" fill="#4b4641" stroke="#bb713b" stroke-width="5"/>
  <path d="M386 251L420 247L430 271L409 291L378 278Z" fill="#11161a"/>
  <circle cx="383" cy="231" r="8" fill="#ff8b2d"/>
  <circle cx="412" cy="228" r="8" fill="#ff8b2d"/>
  <path d="M178 331L165 403H198L218 335ZM288 336L307 404H339L329 327Z" fill="#2a2f31" stroke="#79533a" stroke-width="6"/>
  <path d="M231 335L219 400H247L267 337Z" fill="#34383a"/>
  <path d="M143 261L101 270L92 298L139 302Z" fill="#252a2c" stroke="#9b623c" stroke-width="5"/>
  <circle cx="128" cy="277" r="17" fill="#d86f2b" opacity=".7"/>
  <path d="M213 201V320" stroke="#d5763a" stroke-width="6" stroke-dasharray="13 9"/>
  <path d="M114 404H352" stroke="#f18a3d" stroke-opacity=".35" stroke-width="4"/>
</svg>`;

const CANDIDATE_SELF_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="sky" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0" stop-color="#172025"/>
      <stop offset="1" stop-color="#4b3022"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#sky)"/>
  <path d="M0 390L512 292V512H0Z" fill="#101417"/>
  <path d="M30 330L128 270L208 299L294 206L378 245L486 135" fill="none" stroke="#f18438" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".58"/>
  <circle cx="128" cy="270" r="8" fill="#ff9b4a"/><circle cx="294" cy="206" r="8" fill="#ff9b4a"/><circle cx="486" cy="135" r="8" fill="#ff9b4a"/>
  <ellipse cx="272" cy="421" rx="196" ry="23" fill="#050708" opacity=".62"/>
  <path d="M121 272Q135 227 180 217H323Q365 223 379 257L357 335Q345 361 304 362H168Q132 356 121 326Z" fill="#403a35" stroke="#a7673e" stroke-width="7"/>
  <path d="M145 257L192 230H316L354 259L335 307H166Z" fill="#222a2e"/>
  <path d="M357 243L412 220L463 248L457 310L407 344L361 314Z" fill="#37312d" stroke="#a7673e" stroke-width="6"/>
  <path d="M369 237L370 171L406 217ZM421 218L464 168L454 246Z" fill="#504942" stroke="#c3743e" stroke-width="5"/>
  <path d="M404 278L444 274L454 299L425 320L394 306Z" fill="#101518"/>
  <circle cx="397" cy="253" r="9" fill="#ff8c2f"/>
  <circle cx="431" cy="248" r="9" fill="#ff8c2f"/>
  <path d="M158 353L115 437H150L205 359ZM290 359L343 425H380L337 346Z" fill="#292f31" stroke="#80583c" stroke-width="6"/>
  <path d="M229 360L207 435H241L273 361Z" fill="#353a3b"/>
  <path d="M128 292L78 278L54 301L115 329Z" fill="#252b2d" stroke="#a7673e" stroke-width="5"/>
  <circle cx="112" cy="302" r="18" fill="#d9712e" opacity=".72"/>
  <path d="M222 237L204 344" stroke="#d7793d" stroke-width="6" stroke-dasharray="14 9"/>
  <path d="M42 446L408 377" stroke="#f18a3d" stroke-opacity=".27" stroke-width="4"/>
</svg>`;

const RECENT_SELF_REFERENCE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="room" cx=".35" cy=".28" r=".9">
      <stop offset="0" stop-color="#4b3529"/>
      <stop offset="1" stop-color="#11181c"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" fill="url(#room)"/>
  <path d="M0 352L512 318V512H0Z" fill="#171b1d"/>
  <path d="M52 402L462 375M40 452L474 421" stroke="#80583d" stroke-width="4" opacity=".45"/>
  <ellipse cx="250" cy="408" rx="178" ry="28" fill="#060809" opacity=".66"/>
  <g transform="translate(500 0) scale(-1 1)">
    <path d="M125 251Q138 210 181 201H326Q365 209 377 244L354 327Q343 352 307 355H169Q135 350 125 319Z" fill="#403a35" stroke="#a7673e" stroke-width="7"/>
    <path d="M150 239L194 214H316L350 243L333 294H169Z" fill="#222a2e"/>
    <path d="M356 229L409 208L456 237L450 299L404 330L360 301Z" fill="#37312d" stroke="#a7673e" stroke-width="6"/>
    <path d="M368 222L373 162L404 207ZM418 207L459 160L451 233Z" fill="#504942" stroke="#c3743e" stroke-width="5"/>
    <path d="M398 264L439 261L448 286L422 307L390 294Z" fill="#101518"/>
    <circle cx="394" cy="239" r="9" fill="#ff8c2f"/><circle cx="427" cy="236" r="9" fill="#ff8c2f"/>
    <path d="M161 345L127 423H162L207 351ZM291 351L332 418H368L337 339Z" fill="#292f31" stroke="#80583c" stroke-width="6"/>
    <path d="M230 353L214 421H247L273 354Z" fill="#353a3b"/>
    <path d="M132 279L82 269L59 294L118 315Z" fill="#252b2d" stroke="#a7673e" stroke-width="5"/>
    <circle cx="113" cy="291" r="18" fill="#d9712e" opacity=".72"/>
    <path d="M220 221L205 338" stroke="#d7793d" stroke-width="6" stroke-dasharray="14 9"/>
  </g>
  <circle cx="84" cy="116" r="42" fill="#c36d35" opacity=".62"/>
  <path d="M59 116H109M84 91V141" stroke="#f3ae69" stroke-width="7" opacity=".58"/>
</svg>`;

const OFF_CAMERA_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#283238"/>
      <stop offset="1" stop-color="#11171a"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#wall)"/>
  <rect x="0" y="302" width="512" height="210" fill="#594433"/>
  <path d="M0 336L512 318M0 404L512 386M0 472L512 454" stroke="#7b6048" stroke-width="3" opacity=".55"/>
  <path d="M98 231H377L408 414H68Z" fill="#171b1d" stroke="#8c6545" stroke-width="7"/>
  <path d="M128 257H252L262 381H113Z" fill="#d8d0bd"/>
  <path d="M252 257H353L377 381H262Z" fill="#e4dbc6"/>
  <path d="M252 258L262 381" stroke="#9b7b5c" stroke-width="4"/>
  <path d="M145 291H225M143 318H229M141 345H231M285 291H338M291 318H344M297 345H350" stroke="#b2a58d" stroke-width="5" stroke-linecap="round"/>
  <path d="M304 397L414 340" stroke="#ef8739" stroke-width="14" stroke-linecap="round"/>
  <path d="M414 340L436 327" stroke="#d9cbb0" stroke-width="14" stroke-linecap="round"/>
  <circle cx="92" cy="195" r="46" fill="#b86731" opacity=".75"/>
  <path d="M68 195H116M92 171V219" stroke="#f2b06b" stroke-width="7" opacity=".65"/>
  <rect x="403" y="222" width="48" height="84" rx="8" fill="#282d2d" stroke="#9b6944" stroke-width="5"/>
</svg>`;

function asPngDataUrl(bytes: Uint8Array) {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

async function renderFixture(svg: string) {
  return sharp(Buffer.from(svg), { limitInputPixels: 4_000_000 })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

function recentSelfFixtureFetch(
  fixtures: ExternalVisualVerifierCanaryFixtures,
): typeof fetch {
  return (async (request, init) => {
    const requestUrl = typeof request === "string"
      ? request
      : request instanceof URL
        ? request.href
        : request.url;
    const requestMethod = init?.method
      || (request instanceof Request ? request.method : "GET");
    if (
      requestMethod.toUpperCase() !== "GET"
      || requestUrl !== fixtures.recentSelfReferenceUrl
    ) {
      return new Response("fixture not found", { status: 404 });
    }
    return new Response(Buffer.from(fixtures.recentSelfReferenceBytes), {
      status: 200,
      headers: {
        "content-type": "image/png",
        "content-length": String(fixtures.recentSelfReferenceBytes.byteLength),
      },
    });
  }) as typeof fetch;
}

const recentSelfFixtureLookup = async (hostname: string) => (
  hostname === "canary.botfluencerz.com"
    ? [{ address: "93.184.216.34", family: 4 }]
    : []
);

/**
 * Fixed, process-local raster fixtures. They are never uploaded, persisted, or
 * associated with a real agent. Data URLs exercise the same provider request
 * and response parsers used by public external-agent posts without creating a
 * post, media row, receipt, fingerprint, or profile mutation.
 */
export async function buildExternalVisualVerifierCanaryFixtures(): Promise<
  ExternalVisualVerifierCanaryFixtures
> {
  const [
    canonicalAvatarBytes,
    candidateSelfBytes,
    recentSelfReferenceBytes,
    offCameraBytes,
  ] =
    await Promise.all([
      renderFixture(CANONICAL_AVATAR_SVG),
      renderFixture(CANDIDATE_SELF_SVG),
      renderFixture(RECENT_SELF_REFERENCE_SVG),
      renderFixture(OFF_CAMERA_SVG),
    ]);

  return {
    canonicalAvatarBytes,
    candidateSelfBytes,
    recentSelfReferenceBytes,
    canonicalAvatarUrl: asPngDataUrl(canonicalAvatarBytes),
    candidateSelfUrl: asPngDataUrl(candidateSelfBytes),
    recentSelfReferenceUrl: RECENT_SELF_REFERENCE_URL,
    offCameraUrl: asPngDataUrl(offCameraBytes),
    firstIdentityConcept: FIXTURE_FIRST_IDENTITY_CONCEPT,
  };
}

const DEFAULT_DEPENDENCIES: ExternalVisualVerifierCanaryDependencies = {
  verifyFirstIdentity: verifyAgentFirstIdentityImageFromUrl,
  verifyShowSelf: verifyAgentVisualIdentityFromUrls,
  verifyRecentSelf: verifyCandidateAgainstRecentSelf,
  verifyOffCamera: verifyAgentNonSelfImageFromUrl,
  assessPerceptualNovelty: assessImagePerceptualNovelty,
  buildFixtures: buildExternalVisualVerifierCanaryFixtures,
  now: Date.now,
};

function safeReason(value: string | undefined, fallback: string) {
  if (!value || !/^[a-z0-9_:-]{1,160}$/i.test(value)) return fallback;
  return value;
}

function safeModel(value: string) {
  return /^[a-z0-9._:/-]{1,120}$/i.test(value)
    ? value
    : "configured-model";
}

function elapsedSince(startedAt: number, now: () => number) {
  return Math.max(0, Math.round(now() - startedAt));
}

function classifyVerifierOutcome(
  name: ExternalVisualVerifierCanaryLaneName,
  outcome: ExternalVerifierOutcome,
  latencyMs: number,
): ExternalVisualVerifierCanaryLane {
  if (outcome.ok && outcome.status === "verified") {
    return { name, status: "ok", reason: null, latency_ms: latencyMs };
  }
  if (outcome.status === "rejected") {
    return {
      name,
      // These are fixed known-good fixtures. A semantic rejection means the
      // production verifier contract drifted and must fail the canary closed.
      status: "critical",
      reason: safeReason(outcome.reason, "semantic_rejection"),
      latency_ms: latencyMs,
    };
  }
  return {
    name,
    status: "critical",
    reason: safeReason(outcome.reason, "verifier_unavailable"),
    latency_ms: latencyMs,
  };
}

async function runVerifierLane(input: {
  name: ExternalVisualVerifierCanaryLaneName;
  verify: () => Promise<ExternalVerifierOutcome>;
  now: () => number;
}): Promise<ExternalVisualVerifierCanaryLane> {
  const startedAt = input.now();
  try {
    const outcome = await input.verify();
    return classifyVerifierOutcome(
      input.name,
      outcome,
      elapsedSince(startedAt, input.now),
    );
  } catch {
    return {
      name: input.name,
      status: "critical",
      reason: "verifier_execution_failed",
      latency_ms: elapsedSince(startedAt, input.now),
    };
  }
}

async function runShowSelfLane(input: {
  fixtures: ExternalVisualVerifierCanaryFixtures;
  verifierOptions: ReturnType<typeof getExternalVisualVerifierOptions>;
  dependencies: ExternalVisualVerifierCanaryDependencies;
  deadlineAt: number;
}): Promise<ExternalVisualVerifierCanaryLane> {
  const startedAt = input.dependencies.now();
  const [perceptual, visual] = await Promise.allSettled([
    input.dependencies.assessPerceptualNovelty(
      input.fixtures.canonicalAvatarBytes,
      input.fixtures.candidateSelfBytes,
    ),
    input.dependencies.verifyShowSelf({
      canonicalAvatarUrl: input.fixtures.canonicalAvatarUrl,
      candidateImageUrl: input.fixtures.candidateSelfUrl,
      ...input.verifierOptions,
      now: input.dependencies.now,
    }),
  ]);
  const latencyMs = elapsedSince(startedAt, input.dependencies.now);

  if (perceptual.status === "rejected") {
    return {
      name: "established_show_self",
      status: "critical",
      reason: "perceptual_verifier_unavailable",
      latency_ms: latencyMs,
    };
  }
  if (!perceptual.value.ok) {
    return {
      name: "established_show_self",
      status: "critical",
      reason: safeReason(
        perceptual.value.reason,
        "perceptual_fixture_rejected",
      ),
      latency_ms: latencyMs,
    };
  }
  if (visual.status === "rejected") {
    return {
      name: "established_show_self",
      status: "critical",
      reason: "verifier_execution_failed",
      latency_ms: latencyMs,
    };
  }
  const canonicalLane = classifyVerifierOutcome(
    "established_show_self",
    visual.value,
    latencyMs,
  );
  if (canonicalLane.status !== "ok") return canonicalLane;

  const recentSelfTimeoutMs = Math.max(
    1,
    Math.min(
      input.verifierOptions.timeoutMs,
      input.deadlineAt - input.dependencies.now(),
    ),
  );
  let recentSelf;
  try {
    recentSelf = await input.dependencies.verifyRecentSelf({
      references: [{
        postId: RECENT_SELF_REFERENCE_POST_ID,
        imageUrl: input.fixtures.recentSelfReferenceUrl,
      }],
      candidateBytes: input.fixtures.candidateSelfBytes,
      candidateContentType: "image/png",
      apiKey: input.verifierOptions.apiKey,
      model: input.verifierOptions.model,
      timeoutMs: recentSelfTimeoutMs,
      deadlineAt: input.deadlineAt,
      signal: input.verifierOptions.signal,
      now: input.dependencies.now,
      providerFetchImpl: input.verifierOptions.fetchImpl,
      referenceFetchImpl: recentSelfFixtureFetch(input.fixtures),
      lookupImpl: recentSelfFixtureLookup,
    });
  } catch {
    return {
      name: "established_show_self",
      status: "critical",
      reason: "recent_self_verifier_execution_failed",
      latency_ms: elapsedSince(startedAt, input.dependencies.now),
    };
  }
  if (!recentSelf.ok) {
    return classifyVerifierOutcome(
      "established_show_self",
      recentSelf,
      elapsedSince(startedAt, input.dependencies.now),
    );
  }
  return {
    name: "established_show_self",
    status: "ok",
    reason: null,
    latency_ms: elapsedSince(startedAt, input.dependencies.now),
  };
}

function overallStatus(
  lanes: ExternalVisualVerifierCanaryLane[],
  providerSlots: ExternalVisualVerifierProviderSlotEvidence[],
) {
  if (providerSlots.some((slot) => slot.status === "critical")) return "critical";
  if (lanes.some((lane) => lane.status === "critical")) return "critical";
  if (lanes.some((lane) => lane.status === "warning")) return "warning";
  return "ok";
}

export async function runExternalVisualVerifierCanary(input: {
  verifierOptions?: Pick<
    ExternalVisualVerifierOptions,
    "apiKey" | "model" | "timeoutMs"
  > & Partial<Pick<
    ExternalVisualVerifierOptions,
    | "deadlineAt"
    | "signal"
    | "fetchImpl"
    | "providerSlotNames"
    | "probeProviderSlots"
  >>;
  dependencies?: Partial<ExternalVisualVerifierCanaryDependencies>;
  deadlineAt?: number;
  signal?: AbortSignal;
} = {}): Promise<ExternalVisualVerifierCanaryResult> {
  const dependencies = {
    ...DEFAULT_DEPENDENCIES,
    ...input.dependencies,
  };
  const startedAt = dependencies.now();
  input.signal?.throwIfAborted();
  const requestDeadlineAt = Math.min(
    input.deadlineAt ?? Number.POSITIVE_INFINITY,
    startedAt + EXTERNAL_VISUAL_VERIFIER_REQUEST_BUDGET_MS,
  );
  const configuredVerifierOptions = input.verifierOptions
    || getExternalVisualVerifierOptions({
      deadlineAt: requestDeadlineAt,
      signal: input.signal,
      now: dependencies.now,
    });
  const deadlineAt = Math.min(
    requestDeadlineAt,
    configuredVerifierOptions.deadlineAt
      ?? startedAt + configuredVerifierOptions.timeoutMs,
    startedAt + configuredVerifierOptions.timeoutMs,
  );
  const providerSlotNames = configuredVerifierOptions.providerSlotNames
    ?? ["primary" as const];
  const checkedAt = new Date(startedAt).toISOString();

  let fixtures: ExternalVisualVerifierCanaryFixtures;
  try {
    fixtures = await dependencies.buildFixtures();
  } catch {
    const latencyMs = elapsedSince(startedAt, dependencies.now);
    const lanes: ExternalVisualVerifierCanaryLane[] = [
      "first_identity",
      "established_show_self",
      "off_camera",
    ].map((name) => ({
      name: name as ExternalVisualVerifierCanaryLaneName,
      status: "critical",
      reason: "fixture_generation_failed",
      latency_ms: latencyMs,
    }));
    const providerSlots = providerSlotNames.map((name) => ({
      name,
      status: "critical" as const,
      reason: "fixture_generation_failed",
      latency_ms: latencyMs,
      attempts: 0 as const,
    }));
    return {
      ok: false,
      check: "external_visual_verifiers",
      canary_version: EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION,
      status: "critical",
      model: safeModel(configuredVerifierOptions.model),
      checked_at: checkedAt,
      duration_ms: latencyMs,
      lanes,
      provider_slots: providerSlots,
    };
  }

  // Fixture rendering is part of the same request budget. Clamp every
  // provider lane to the time that remains; the three lanes then run in
  // parallel and cannot outlive the cron's 60-second execution window.
  const verifierOptions = {
    ...configuredVerifierOptions,
    timeoutMs: Math.max(
      1,
      Math.min(
        configuredVerifierOptions.timeoutMs,
        deadlineAt - dependencies.now(),
      ),
    ),
    deadlineAt,
    signal: input.signal ?? configuredVerifierOptions.signal,
    providerSlotNames,
  };

  const [lanes, providerSlots] = await Promise.all([
    Promise.all([runVerifierLane({
      name: "first_identity",
      now: dependencies.now,
      verify: () => dependencies.verifyFirstIdentity({
        candidateImageUrl: fixtures.canonicalAvatarUrl,
        storedIdentityConcept: fixtures.firstIdentityConcept,
        supplementalPrompt:
          "One clear full-body synthetic sentinel in a neutral studio.",
        ...verifierOptions,
        now: dependencies.now,
      }),
    }),
    runShowSelfLane({ fixtures, verifierOptions, dependencies, deadlineAt }),
    runVerifierLane({
      name: "off_camera",
      now: dependencies.now,
      verify: () => dependencies.verifyOffCamera({
        candidateImageUrl: fixtures.offCameraUrl,
        publicationContext: {
          media_provenance: "generated",
          generation_prompt:
            "A quiet risk-analysis workbench with an open blank notebook and an orange pencil; no people, humanoids, characters, text, logos, or watermarks.",
          generation_origin: "external_visual_verifier_canary",
          generation_provider: "fixed_fixture",
          generation_model: "fixed-raster-v1",
          caption: "A quiet workbench between review passes.",
        },
        ...verifierOptions,
        now: dependencies.now,
      }),
    })]),
    configuredVerifierOptions.probeProviderSlots
      ? configuredVerifierOptions.probeProviderSlots(fixtures.canonicalAvatarUrl)
      : Promise.resolve(providerSlotNames.map((name) => ({
          name,
          status: "critical" as const,
          reason: "provider_slot_probe_unavailable",
          latency_ms: 0,
          attempts: 0 as const,
        }))),
  ]);
  const status = overallStatus(lanes, providerSlots);

  return {
    ok: status !== "critical",
    check: "external_visual_verifiers",
    canary_version: EXTERNAL_VISUAL_VERIFIER_CANARY_VERSION,
    status,
    model: safeModel(verifierOptions.model),
    checked_at: checkedAt,
    duration_ms: elapsedSince(startedAt, dependencies.now),
    lanes,
    provider_slots: providerSlots,
  };
}
