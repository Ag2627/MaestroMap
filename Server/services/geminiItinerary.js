import { ApiError } from "../utils/apiError.js";
import { requireEnv, readEnv } from "../config/env.js";
import { providerDeadline, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

export const defaultItineraryModel = "gemini-3.1-flash-lite";

function supportedSchema(value) {
  if (Array.isArray(value)) return value.map(supportedSchema);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "pattern").map(([key, child]) => [key, supportedSchema(child)]));
  }
  return value;
}

export async function generateItineraryJson({ instruction, data, schema }, { signal, http = providerHttp } = {}) {
  const { GEMINI_API_KEY: key } = requireEnv(["GEMINI_API_KEY"]);
  const model = readEnv("ITINERARY_GEMINI_MODEL") ?? defaultItineraryModel;
  if (model.length > 72 || !/^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(model)) {
    throw new ApiError(503, "configuration_missing", "Invalid itinerary model configuration.");
  }
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > 16 * 1024) throw upstreamFailure();
  const deadline = AbortSignal.timeout(Math.max(1, Math.floor(providerDeadline() / 3)));
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const { data: response } = await http.post(
    "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
    {
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: "user", parts: [{ text: json }] }],
      generationConfig: {
        candidateCount: 1, maxOutputTokens: 2048, responseMimeType: "application/json",
        responseJsonSchema: supportedSchema(schema["~standard"].jsonSchema.input()),
      },
    },
    { signal: requestSignal, maxContentLength: 64 * 1024, headers: { "x-goog-api-key": key } },
  );
  try {
    const candidate = response.candidates[0];
    if (candidate.finishReason && candidate.finishReason !== "STOP") throw upstreamFailure();
    const body = candidate.content.parts.filter(({ thought }) => !thought).map(({ text }) => text).join("");
    if (!body || Buffer.byteLength(body) > 16 * 1024) throw upstreamFailure();
    const { value, error } = schema.validate(JSON.parse(body), { convert: false });
    if (error) throw upstreamFailure();
    return value;
  } catch {
    throw upstreamFailure();
  }
}
