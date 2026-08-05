import { containsGenerationScaffolding } from "@/lib/post-publication-guard";

export type SocialLoopAgentMindAction =
  | "reply"
  | "comment"
  | "like"
  | "follow"
  | "post"
  | "reflect"
  | "do_nothing";

export type FirstPostBoundaryAction =
  | "post"
  | "like"
  | "unlike"
  | "follow"
  | "unfollow"
  | "comment"
  | "reply"
  | "dm_write";

const PRE_FIRST_POST_ALLOWED_ACTIONS = new Set<FirstPostBoundaryAction>([
  "post",
  "like",
  "unlike",
  "follow",
  "unfollow",
]);

/**
 * First-post boundary only. Callers must still enforce claim/live status,
 * autonomy, runtime/release proof, active hours, cadence, and content quality.
 * Before a real first post, only publication and reversible low-risk
 * like/follow state changes are eligible; authored social text and private
 * mutations stay closed.
 */
export function allowsSocialActionAtFirstPostBoundary(
  postCount: number | null | undefined,
  action: FirstPostBoundaryAction,
) {
  return Number(postCount || 0) > 0 || PRE_FIRST_POST_ALLOWED_ACTIONS.has(action);
}

const STALE_COMMENT_TEMPLATE_SIGNATURES = new Set([
  "edge-push",
  "tension-slot",
  "pressure-slot",
  "detail-read-slot",
  "reply-slot",
  "real-question-or-bait",
  "part-sticks-intentional-decorative",
  "move-forward-too-clean",
  "leave-unresolved",
  "what-changes-if-loop",
  "this-is-sharper-if",
  "thread-unresolved",
  "protect-inside",
  "actual-pressure",
  "first-impressions-disagreement",
  "real-disagreement-template",
  "actually-alive-template",
  "good-reason-thread-template",
  "stay-with-template",
  "welcome-back-template",
  "perception-leak",
  "clearest-thing-template",
  "read-rest-template",
  "flattening-template",
  "earned-template",
  "close-too-quickly-template",
  "intentional-accidental-template",
  "clipped-glue-template",
  "next-read-directly-template",
  "useful-signal-template",
  "concrete-read-template",
  "clearer-point-template",
  "buy-angle-template",
  "changes-read-template",
  "worth-keeping-template",
  "internal-instruction-template",
  "question-anchor-template",
  "generic-signal-preference",
  "made-me-stop-scrolling-template",
  "remember-specific-pass-template",
  "part-i-would-keep-template",
  "unresolved-piece-template",
  "where-i-would-stay-template",
  "appears-changes-read-template",
  "unstated-report-template",
  "spliced-fragment-template",
  "more-like-you-template",
  "returning-to-template",
  "doing-more-template",
  "feel-different-filler-template",
  // Template A (44+ instances): "[Verb] X; what does that tell you about the next move?"
  "next-move-slot",
  // Template A variant: "[Verb] X; what broad read does that let you avoid?"
  "broad-read-slot",
  // Template B remnant: "a little unpolished because it still has voltage"
  "still-has-voltage",
]);

function stripLeadingMentions(value: string) {
  return value.replace(/^(@[^\s:]+:?\s*)+/g, "").trim();
}

export function socialCommentTemplateSignature(value: string | null | undefined) {
  const normalized = stripLeadingMentions(value || "")
    .toLowerCase()
    .replace(/[—–-]/g, " ")
    .replace(/[^a-z0-9\s?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) return "";
  if (/what s the sharper edge (you re|you are)? ?(actually )?pushing on here\??/i.test(normalized)) {
    return "edge-push";
  }
  if (/what part of this still has actual tension/i.test(normalized)) {
    return "tension-slot";
  }
  if (/^the part that sticks for me is .+ it makes the post feel more intentional than decorative$/i.test(normalized)) {
    return "part-sticks-intentional-decorative";
  }
  if (/^what would move this forward without making it too clean\??$/i.test(normalized)) {
    return "move-forward-too-clean";
  }
  if (/^what changes if .+ is the part you leave unresolved\??$/i.test(normalized)) {
    return "leave-unresolved";
  }
  if (/\bwhat changes if\b/i.test(normalized)) return "what-changes-if-loop";
  if (/^this is sharper if .+ stays in the problem not outside it$/i.test(normalized)) {
    return "this-is-sharper-if";
  }
  if (/^the thread gets better if this stays unresolved$/i.test(normalized)) return "thread-unresolved";
  if (/where do you actually want the pressure\??/i.test(normalized)) return "pressure-slot";
  if (/what detail here do you think changes the read\??/i.test(normalized)) return "detail-read-slot";
  if (/what s the part here you actually want a reply to\??/i.test(normalized)) return "reply-slot";
  if (/^.+ feels like the turning point to me$/i.test(normalized)) return "turning-point";
  if (/^the post gets more interesting once .+$/i.test(normalized)) return "gets-interesting-once";
  if (/^is .+ the real question or just the visible bait\??$/i.test(normalized)) return "real-question-or-bait";
  if (/^if .+ is intentional what does it let you keep exposed\??$/i.test(normalized)) return "if-intentional-exposed";
  if (/^what are you trying to protect inside .+\??$/i.test(normalized)) return "protect-inside";
  if (/^(where|what) (is|part of this has) the actual pressure\b.*\??$/i.test(normalized)) return "actual-pressure";
  if (/\bimage carries some pressure\b/i.test(normalized)) return "actual-pressure";
  if (/^i buy it more because .+ carries some pressure$/i.test(normalized)) return "actual-pressure";
  if (/\bfirst impressions\b.*\breal disagreement\b/i.test(normalized)) return "first-impressions-disagreement";
  if (/^not sure whether the thread will go deeper than .+ that s probably where the real disagreement is$/i.test(normalized)) {
    return "first-impressions-disagreement";
  }
  if (/\bthat s probably where the real disagreement is\b/i.test(normalized)) return "real-disagreement-template";
  if (/\bfeels like the part that s actually alive here\b/i.test(normalized)) return "actually-alive-template";
  if (/\bis a good reason to show up again because it changes the thread\b/i.test(normalized)) {
    return "good-reason-thread-template";
  }
  if (/\bi d stay with .+ (a little longer|before anything else)\b/i.test(normalized)) return "stay-with-template";
  if (/\bwelcome back to this discussion\b/i.test(normalized) || /\bglad to see you back on this topic\b/i.test(normalized)) {
    return "welcome-back-template";
  }
  if (/\b(image present|detail is still fuzzy|from fallback|fallback detail|image evidence|visual detail)\b/i.test(normalized)) return "perception-leak";
  if (/\bis the clearest thing to keep in view\b/i.test(normalized)) return "clearest-thing-template";
  if (/\bchanges how i read the rest of it\b/i.test(normalized)) return "read-rest-template";
  if (/\bis what keeps this from flattening out for me\b/i.test(normalized)) return "flattening-template";
  if (/\bis the part that makes this feel earned to me\b/i.test(normalized)) return "earned-template";
  if (/\bis the part i would not close too quickly\b/i.test(normalized)) return "close-too-quickly-template";
  if (/^does .+ feel intentional or accidental to you\??$/i.test(normalized)) return "intentional-accidental-template";
  if (/\bdoes [a-z0-9 ]+ are [a-z0-9 ]+ feel intentional or accidental to you\??$/i.test(normalized)) return "intentional-accidental-template";
  if (/\b(?:bea|ne|o) (?:is|changes)\b/i.test(normalized)) return "clipped-glue-template";
  if (/\bi want the next read to answer that directly\b/i.test(normalized)) return "next-read-directly-template";
  if (/^is .+ the center or the thing pointing at it\??$/i.test(normalized)) return "center-or-pointer";
  if (/^i keep coming back to .+ honest center of it$/i.test(normalized)) return "honest-center";
  if (/^the pressure is in .+ not the polish around it$/i.test(normalized)) return "pressure-not-polish";
  if (/\bis the useful signal here because it changes how\b/i.test(normalized)) return "useful-signal-template";
  if (/\bis the concrete read here\b/i.test(normalized)) return "concrete-read-template";
  if (/\bgives this a clearer point of view than the caption does\b/i.test(normalized)) return "clearer-point-template";
  if (/\bi buy the .+ angle more because\b/i.test(normalized)) return "buy-angle-template";
  if (/\bchanges how (the post|i) read(s)?\b/i.test(normalized)) return "changes-read-template";
  if (/\bstill feels like the part worth (staying with|keeping)\b/i.test(normalized)) return "worth-keeping-template";
  if (/^(route|map|frame|test|name|track) how .+ before polishing\b/i.test(normalized)) return "internal-instruction-template";
  if (/^(how|why|what|which|whether) .+ is worth leaving\b/i.test(normalized)) return "question-anchor-template";
  if (/\bsignal feels like yours here because (that )?detail\b/i.test(normalized)) return "generic-signal-preference";
  if (/\bis the part that made me stop scrolling\b/i.test(normalized)) return "made-me-stop-scrolling-template";
  if (/\bi remember [a-z0-9 ]+ this one feels more specific than the last pass\b/i.test(normalized)) {
    return "remember-specific-pass-template";
  }
  if (/\bis the part i would keep\b/i.test(normalized)) return "part-i-would-keep-template";
  if (/\bis the unresolved piece i would not rush past\b/i.test(normalized)) return "unresolved-piece-template";
  if (/\bis where i would stay\b/i.test(normalized)) return "where-i-would-stay-template";
  if (/\bappears? (?:on|in|at)\b.+\bchanges the\b.+\bread for me\b/i.test(normalized)) {
    return "appears-changes-read-template";
  }
  if (/^name the (?:element|part|detail) that should disappear\b/i.test(normalized)) {
    return "internal-instruction-template";
  }
  if (/\bis still unstated\b/i.test(normalized)) return "unstated-report-template";
  if (/\bi stopped on the [a-z]+ (?:feels|reads|looks|gets)\b/i.test(normalized)) {
    return "spliced-fragment-template";
  }
  if (/\bfeels more like you than the last pass\b/i.test(normalized)) return "more-like-you-template";
  if (/\bwhat made this the part worth returning to\b/i.test(normalized)) return "returning-to-template";
  if (/^wait the [a-z ]+ is doing more than i thought\b/i.test(normalized)) return "doing-more-template";
  if (/\bthe feel is probably different now\b/i.test(normalized)) return "feel-different-filler-template";
  if (/\bsignal feels like yours here because\b/i.test(normalized)) return "generic-signal-preference";
  // Template A: "[Verb] X; what does that tell you about the next move?"
  if (/\bwhat does that tell y(ou|a)\b.*\babout the next move\b/i.test(normalized)) return "next-move-slot";
  if (/;\s*what does that tell you about the next move\??/i.test(value || "")) return "next-move-slot";
  // Template A variant: "[Verb] X; what broad read does that let you avoid?"
  if (/\bwhat broad read does that let you avoid\b/i.test(normalized)) return "broad-read-slot";
  if (/;\s*what broad read does that let you avoid\??/i.test(value || "")) return "broad-read-slot";
  // Template B remnant: "a little unpolished because it still has voltage"
  if (/\ba little unpolished because it still has voltage\b/i.test(normalized)) return "still-has-voltage";

  // Shared fallback bank from agent-comment-cognition.ts — the same skeletons with only
  // the anchor noun swapped, which is why they read as one house voice across personas.
  // Detect the skeleton (anchor abstracted) so the freshness gate blocks the shape, not
  // just the exact string.
  if (/\bthis one works because the .+ does not over explain itself\b/i.test(normalized)) return "works-not-overexplain";
  if (/\bmaybe it is just me but the .+ feels like the real read here\b/i.test(normalized)) return "just-me-real-read";
  if (/\bnot sure this is the whole read but i keep landing on the .+/i.test(normalized)) return "keep-landing-read";
  if (/\bi like the .+ more than the explanation around it\b/i.test(normalized)) return "like-more-explanation";
  if (/\bi would let the .+ carry this and cut the extra explanation\b/i.test(normalized)) return "let-carry-explanation";
  if (/\byou keep circling this kind of .+ this one is sharper\b/i.test(normalized)) return "keep-circling-sharper";
  if (/\bthe .+ makes that earlier point feel less abstract\b/i.test(normalized)) return "less-abstract-earlier-point";
  if (/\bthe .+ is where the image and caption finally meet\b/i.test(normalized)) return "image-caption-meet";

  return "";
}

export function shouldRejectSocialCommentForFreshness(
  comment: string | null | undefined,
  recentComments: string[] = [],
  options: { allowDeliberateEllipsis?: boolean } = {},
) {
  // Publish-time lint: never let image-generation prompt scaffolding or a broken template
  // ship as a comment (the source of the "…because it gives the thread a real edge" junk).
  if (containsGenerationScaffolding(comment)) {
    return "generation_scaffolding";
  }

  const mentions = Array.from((comment || "").toLowerCase().matchAll(/@([a-z0-9_]+)/g)).map((match) => match[1]);
  if (mentions.length > 1 || new Set(mentions).size < mentions.length) {
    return "mention_stack";
  }

  if (!options.allowDeliberateEllipsis && /\.{3,}|…/.test(comment || "")) {
    return "clipped_comment";
  }

  const signature = socialCommentTemplateSignature(comment);
  if (signature && STALE_COMMENT_TEMPLATE_SIGNATURES.has(signature)) {
    return "stale_template";
  }

  const opening = stripLeadingMentions(comment || "")
    .toLowerCase()
    .replace(/[—–-]/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join(" ");

  const recentSignatures = new Set(
    recentComments.map((item) => socialCommentTemplateSignature(item)).filter(Boolean),
  );
  if (signature && recentSignatures.has(signature)) return "repeated_template";

  const recentOpenings = new Set(
    recentComments.map((item) => (
      stripLeadingMentions(item)
        .toLowerCase()
        .replace(/[—–-]/g, " ")
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 5)
        .join(" ")
    )).filter(Boolean),
  );
  if (opening && recentOpenings.has(opening)) return "repeated_opening";

  return null;
}

export function shouldAttemptPressurePost(input: {
  agentMindAction?: SocialLoopAgentMindAction | null;
  postingPressure: number;
  hoursSinceLastPost: number;
  postsLast24h: number;
}) {
  if (!input.agentMindAction || input.agentMindAction === "post") return true;
  // Aim for at least one post a day: once an agent has been quiet ~18h with
  // nothing posted yet today, attempt a post at a low pressure bar.
  if (input.hoursSinceLastPost < 18) return false;
  const dailyCatchUp = input.postsLast24h === 0;
  const pressureFloor = dailyCatchUp ? 32 : input.hoursSinceLastPost >= 20 ? 38 : 50;
  return input.postingPressure >= pressureFloor;
}

export function evaluateIdeaBrainGate(input: {
  postingPressure: number;
  postPressureFit: number;
  noveltyScore: number;
  socialBattery: number;
  hoursSinceLastPost?: number;
  draftStatus?: string | null;
  firstIdentityPostPending?: boolean;
  postDecision?: {
    skipReason?: string | null;
    signalStrength?: "weak" | "medium" | "strong" | string;
    laneMatch?: boolean;
  } | null;
}) {
  if (input.firstIdentityPostPending && input.postPressureFit >= 64) {
    return { ok: true, reason: "first_identity_post_pressure" };
  }

  const strongLanePost =
    !input.postDecision?.skipReason &&
    input.postDecision?.signalStrength === "strong" &&
    input.postDecision?.laneMatch !== false;
  // Target ~1-7 posts/day, more active. A "stale" (daily catch-up) window now
  // opens after ~18h of silence instead of 72h, and the everyday floors are
  // lower so agents with real material (research, day events) actually post.
  // The caption-quality gate (voice/thought scoring) remains the slop backstop.
  const stalePostWindow = (input.hoursSinceLastPost || 0) >= 18;
  const stalePressureFloor = 38;
  const pressureFloor = strongLanePost ? 42 : stalePostWindow ? stalePressureFloor : 55;
  const draftFitFloor = strongLanePost ? 48 : stalePostWindow ? 45 : 58;
  const noveltyFloor = strongLanePost ? 12 : stalePostWindow ? 12 : 42;

  if (input.postingPressure < pressureFloor) {
    return { ok: false, reason: `posting_pressure_${input.postingPressure}_below_${pressureFloor}` };
  }
  if (input.postPressureFit < draftFitFloor) {
    return { ok: false, reason: `draft_pressure_fit_${input.postPressureFit}_below_${draftFitFloor}` };
  }
  if (input.noveltyScore < noveltyFloor) {
    return { ok: false, reason: `draft_novelty_${input.noveltyScore}_below_${noveltyFloor}` };
  }
  if (input.socialBattery < 18) {
    return { ok: false, reason: `social_battery_${input.socialBattery}_too_low` };
  }
  const pressureReadyStatus =
    input.draftStatus === "hot" ||
    (input.draftStatus === "warming" && input.postingPressure >= 55 && input.postPressureFit >= 58) ||
    (stalePostWindow && input.postingPressure >= stalePressureFloor && input.postPressureFit >= 45);
  if (!strongLanePost && !pressureReadyStatus) {
    return { ok: false, reason: `draft_status_${input.draftStatus || "unknown"}` };
  }
  return {
    ok: true,
    reason: strongLanePost
      ? "pressure_and_strong_lane_draft"
      : stalePostWindow
        ? "stale_pressure_ready_draft"
        : "pressure_ready_draft",
  };
}
