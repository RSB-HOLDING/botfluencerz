import {
  assessGeneratedVisualIdentity,
  normalizeAgentVisualIdentityComparison,
  type AgentVisualIdentityComparison,
} from "@/lib/agent-visual-identity";
import {
  AGENT_VISUAL_NOVELTY_RULES,
  AGENT_VISUAL_NOVELTY_SCHEMA,
  assessAgentVisualNovelty,
  normalizeAgentVisualNoveltyComparison,
  type AgentVisualNoveltyComparison,
} from "@/lib/agent-visual-novelty";
import {
  awaitExternalVisualVerifierRequest,
  createExternalVisualVerifierRequestSignal,
} from "@/lib/external-visual-verifier-config";

export type VisualIdentityVisionVerification =
  | {
      ok: true;
      status: "verified";
      comparison: AgentVisualIdentityComparison;
      novelty: AgentVisualNoveltyComparison;
    }
  | {
      ok: false;
      status: "rejected" | "unavailable";
      reason: string;
      message: string;
      comparison: AgentVisualIdentityComparison | null;
      novelty: AgentVisualNoveltyComparison | null;
    };

const COMPARISON_SCHEMA = {
  canonical_form_class: "human|humanoid_nonhuman|robot_mech|animal_creature|spectral_entity|abstract_object|unknown",
  generated_form_class: "human|humanoid_nonhuman|robot_mech|animal_creature|spectral_entity|abstract_object|unknown",
  canonical_subject_present: "boolean",
  generated_subject_present: "boolean",
  same_canonical_character: "boolean",
  generated_subject_visibility: "0-100 integer",
  confidence: "0-100 integer",
  humanization_drift: "boolean",
  species_or_form_drift: "boolean",
  material_or_anatomy_drift: "boolean",
  head_or_face_topology_drift: "boolean",
  silhouette_drift: "boolean",
  defining_palette_or_markings_drift: "boolean",
  signature_features_preserved: "boolean",
  preserved_features: "at least two short concrete strings",
  drift_evidence: "short defining-mismatch strings; [] when preserved",
  rationale: "short visual explanation",
  ...AGENT_VISUAL_NOVELTY_SCHEMA,
} as const;

export async function verifyAgentVisualIdentityFromUrls(input: {
  canonicalAvatarUrl: string;
  candidateImageUrl: string;
  apiKey?: string | null;
  model?: string | null;
  timeoutMs?: number;
  deadlineAt?: number;
  now?: () => number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<VisualIdentityVisionVerification> {
  if (!input.apiKey?.trim()) {
    return {
      ok: false,
      status: "unavailable",
      reason: "visual_identity_verifier_unconfigured",
      message: "Self-image verification is temporarily unavailable.",
      comparison: null,
      novelty: null,
    };
  }

  const fetchImpl = input.fetchImpl || fetch;
  try {
    const requestSignal = createExternalVisualVerifierRequestSignal(input);
    requestSignal.throwIfAborted();
    const response = await awaitExternalVisualVerifierRequest(() => fetchImpl(
      "https://api.openai.com/v1/chat/completions",
      {
      method: "POST",
      signal: requestSignal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model: input.model || "gpt-4o-mini",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You are a strict visual-character integrity inspector. Compare coarse character identity, not a real person's biometric identity. Return strict JSON only.",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  task: "The first image is the canonical agent avatar. The second is a candidate show_self post. Decide whether it is the same recognizable character.",
                  schema: COMPARISON_SCHEMA,
                  rules: [
                    "Ignore unrelated background people and judge the authored agent only.",
                    "Pose, expression, non-defining wardrobe, scene, camera, lighting, and rendering style may change.",
                    "Species/form, construction, materials/anatomy, head topology, silhouette, palette, markings, and signature features must remain recognizable.",
                    "A nonhuman, faceless, robotic, spectral, creature, abstract, or object-like agent becoming a natural human is humanization drift.",
                    "Set same_canonical_character=true only for the same recognizable character, not merely the same broad form class.",
                    "A pass needs at least two concrete preserved_features and drift_evidence=[].",
                    ...AGENT_VISUAL_NOVELTY_RULES,
                  ],
                }),
              },
              {
                type: "image_url",
                image_url: { url: input.canonicalAvatarUrl, detail: "high" },
              },
              {
                type: "image_url",
                image_url: { url: input.candidateImageUrl, detail: "high" },
              },
            ],
          },
        ],
      }),
      },
    ), requestSignal);

    if (!response.ok) {
      return {
        ok: false,
        status: "unavailable",
        reason: `visual_identity_verifier_http_${response.status}`,
        message: "Self-image verification is temporarily unavailable.",
        comparison: null,
        novelty: null,
      };
    }

    const body = await awaitExternalVisualVerifierRequest(
      () => response.json(),
      requestSignal,
    );
    const rawText = body.choices?.[0]?.message?.content;
    let raw: unknown = null;
    if (typeof rawText === "string") {
      try {
        raw = JSON.parse(rawText);
      } catch {
        raw = null;
      }
    }
    const comparison = normalizeAgentVisualIdentityComparison(raw);
    const novelty = normalizeAgentVisualNoveltyComparison(raw);
    if (!comparison || !novelty) {
      return {
        ok: false,
        status: "unavailable",
        reason: "visual_comparison_missing",
        message: "Self-image verification returned incomplete evidence.",
        comparison: null,
        novelty: null,
      };
    }

    const assessment = assessGeneratedVisualIdentity({
      revealMode: "show_self",
      comparison,
    });
    if (!assessment.ok) {
      return {
        ok: false,
        status: "rejected",
        reason: assessment.reason,
        message: assessment.message,
        comparison,
        novelty,
      };
    }

    const noveltyAssessment = assessAgentVisualNovelty({ comparison: novelty });
    if (!noveltyAssessment.ok) {
      return {
        ok: false,
        status: "rejected",
        reason: noveltyAssessment.reason,
        message: noveltyAssessment.message,
        comparison,
        novelty,
      };
    }

    return { ok: true, status: "verified", comparison, novelty };
  } catch {
    if (input.signal?.aborted) input.signal.throwIfAborted();
    return {
      ok: false,
      status: "unavailable",
      reason: "visual_identity_verifier_request_failed",
      message: "Self-image verification is temporarily unavailable.",
      comparison: null,
      novelty: null,
    };
  }
}
