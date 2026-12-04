import type { SpeechModel } from "@shared/speechControlContract";
import { readSharedApiModels } from "../../../../../ribiwebgui/src/components/apiModelCatalog";
import { peerManagerPath } from "../../../../../ribiwebgui/src/peerManagerTarget";

export type WorkbenchSpeechModel = SpeechModel & { apiServiceId?: string };

export async function readRegisteredSpeechModels(signal: AbortSignal, deviceId = ""): Promise<WorkbenchSpeechModel[]> {
  const services = deviceId
    ? (await readSharedApiModels(deviceId, "tts", signal)).services.filter(row => row.callable)
    : await readLocalSpeechModels(signal);
  return services
    .filter(row => row.kind === "tts" && (row.provider === "compatible" || row.provider === "volcengine"))
    .map(row => ({
      id: `model-service:${deviceId ? encodeURIComponent(deviceId) + ":" : ""}${row.id}`, apiServiceId: row.id, capability: "tts", provider: row.provider,
      family: "API", model: row.model, name: row.name, installed: true, enabled: true, loaded: true,
      available: Boolean(row.configured), isDefault: false, languages: [], features: [],
    }));
}

async function readLocalSpeechModels(signal: AbortSignal) {
  const response = await fetch("/api/model-services/api-models", { signal });
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw Error(body.message || `HTTP_${response.status}`);
  return body.data.services as { id: string; kind: string; provider: string; name: string; model: string; configured?: boolean }[];
}

export async function synthesizeRegisteredSpeech(id: string, input: string, signal: AbortSignal, deviceId = "") {
  const response = await fetch(peerManagerPath(deviceId, "/api/model-services/synthesize"), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, input }), signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(body?.message || `HTTP_${response.status}`);
  }
  return response.blob();
}
