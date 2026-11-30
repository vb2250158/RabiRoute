import type { SpeechModel } from "@shared/speechControlContract";

export type WorkbenchSpeechModel = SpeechModel & { apiServiceId?: string };

export async function readRegisteredSpeechModels(signal: AbortSignal): Promise<WorkbenchSpeechModel[]> {
  const response = await fetch("/api/model-services/api-models", { signal });
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw Error(body.message || `HTTP_${response.status}`);
  return (body.data.services as { id: string; kind: string; provider: string; name: string; model: string; configured?: boolean }[])
    .filter(row => row.kind === "tts" && (row.provider === "compatible" || row.provider === "volcengine"))
    .map(row => ({
      id: `model-service:${row.id}`, apiServiceId: row.id, capability: "tts", provider: row.provider,
      family: "API", model: row.model, name: row.name, installed: true, enabled: true, loaded: true,
      available: Boolean(row.configured), isDefault: false, languages: [], features: [],
    }));
}

export async function synthesizeRegisteredSpeech(id: string, input: string, signal: AbortSignal) {
  const response = await fetch("/api/model-services/synthesize", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, input }), signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(body?.message || `HTTP_${response.status}`);
  }
  return response.blob();
}
