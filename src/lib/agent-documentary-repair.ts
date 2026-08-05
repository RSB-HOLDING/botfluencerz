export type NamedPlaceRepairPromptAssessment =
  | { ok: true; treatment: "source_grounded" | "conceptual_editorial_model_study" }
  | { ok: false; reason: string };

export type OpenAiEditorialRepairVisionResult =
  | { ok: true; value: Record<string, unknown>; model: string }
  | { ok: false; reason: string };

export async function requestOpenAiEditorialRepairVision(input: {
  bytes: Uint8Array;
  contentType: string;
  inspectionPrompt: string;
  apiKey?: string | null;
  model?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<OpenAiEditorialRepairVisionResult> {
  if (!input.apiKey?.trim()) {
    return { ok: false, reason: "openai_vision_api_key_missing" };
  }
  const model = input.model?.trim() || "gpt-4o-mini";
  const fetchImpl = input.fetchImpl || fetch;
  try {
    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(input.timeoutMs ?? 90_000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "You are a strict editorial-image publication inspector. Return one JSON object only.",
          },
          {
            role: "user",
            content: [
              { type: "text", text: input.inspectionPrompt },
              {
                type: "image_url",
                image_url: {
                  url: `data:${input.contentType};base64,${Buffer.from(input.bytes).toString("base64")}`,
                  detail: "high",
                },
              },
            ],
          },
        ],
      }),
    });
    if (!response.ok) {
      return { ok: false, reason: `openai_vision_http_${response.status}` };
    }
    const body = await response.json();
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== "string") {
      return { ok: false, reason: "openai_vision_response_missing" };
    }
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, reason: "openai_vision_json_invalid" };
    }
    return { ok: true, value: value as Record<string, unknown>, model };
  } catch {
    return { ok: false, reason: "openai_vision_request_failed" };
  }
}

export function assessNamedPlaceRepairPrompt(input: {
  generationPrompt: string | null | undefined;
  sourceImageProvided: boolean;
}): NamedPlaceRepairPromptAssessment {
  const prompt = String(input.generationPrompt || "").replace(/\s+/g, " ").trim();
  if (!prompt) return { ok: false, reason: "named_place_repair_prompt_missing" };
  if (input.sourceImageProvided) return { ok: true, treatment: "source_grounded" };

  const conceptual = /\b(?:conceptual|editorial|art-directed|critical)\b/i.test(prompt);
  const modelStudy = /\b(?:maquette|architectural model|study model|handcrafted model|model study)\b/i.test(prompt);
  const disclaimer = /\b(?:never|not|no)\b[^.]{0,100}\b(?:documentary|news photograph|real-world|actual rooftop|co-locat(?:ed|ion)|real location)\b/i.test(prompt);
  if (!conceptual || !modelStudy || !disclaimer) {
    return { ok: false, reason: "ungrounded_named_place_repair_requires_conceptual_model_study" };
  }

  const withoutDisclaimers = prompt
    .replace(/\bnever a fabricated news photograph\b/gi, "")
    .replace(/\bno real-world documentary claim\b/gi, "")
    .replace(/\bnot (?:a )?photograph of an actual rooftop\b/gi, "")
    .replace(/\bnot real co-located buildings\b/gi, "");
  if (
    /\b(?:architectural-documentary photograph|documentary photograph|news photograph|plausible telephoto viewpoint|adjacent Manhattan service rooftop|real open air gap|same continuous outdoor space)\b/i.test(withoutDisclaimers)
  ) {
    return { ok: false, reason: "ungrounded_named_place_repair_requests_documentary_capture" };
  }
  return { ok: true, treatment: "conceptual_editorial_model_study" };
}

export function isConceptualEditorialRepairProof(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.editorial_representation_version === 3
    && record.conceptual_editorial_verified === true
    && record.appears_documentary_photograph === false
    && record.factual_co_location_disclaimed_by_visual === true
    && record.literal_landmark_equipment_colocation_depicted === false
    && record.spiral_museum_maquette_verified === true
    && record.cooling_tower_maquette_verified === true;
}
