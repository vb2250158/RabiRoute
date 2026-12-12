import { localCliProviderPreview, type LocalCliProvider } from "./localCliCatalog";
import { peerManagerPath } from "./peerManagerTarget";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "./readPreviewCache";

const path = "/api/agent-adapters/antigravityCli/models";
export const antigravityCliProviderId = "antigravityCli";

type AntigravityCliProvider = LocalCliProvider & { catalogState?: "refreshing" | "refresh-failed" };
type ReadMode = "cached" | "latest" | "refresh" | "wait";
const previewKey = ["antigravity-cli-models"];
let snapshot: { checkedAt: number; provider: AntigravityCliProvider | undefined } | undefined;
let pending: { mode: ReadMode; request: Promise<AntigravityCliProvider | undefined> } | undefined;

export const cachedAntigravityCliProvider = () => snapshot
  ? snapshot.provider
  : readPersistentPreview<AntigravityCliProvider>(previewKey);

export async function readPeerAntigravityCliProvider(deviceId: string, signal: AbortSignal, fetchImpl = fetch): Promise<AntigravityCliProvider | undefined> {
  const response = await fetchImpl(peerManagerPath(deviceId, path), { cache: "no-store", signal });
  if (response.status === 404) return;
  if (!response.ok) throw Object.assign(new Error(`Antigravity model discovery returned HTTP ${response.status}`), { status: response.status });
  const provider = await response.json() as AntigravityCliProvider;
  if (provider.id !== antigravityCliProviderId || !Array.isArray(provider.models)) {
    throw new Error("Antigravity CLI did not return its model list");
  }
  return provider;
}

export function readAntigravityCliProvider(mode: ReadMode = "cached"): Promise<AntigravityCliProvider | undefined> {
  if (pending) {
    if (mode === "cached" || mode === "latest" || mode === pending.mode || pending.mode === "refresh") return pending.request;
    return pending.request.catch(() => undefined).then(() => readAntigravityCliProvider(mode));
  }
  if (mode === "cached" && snapshot && Date.now() - snapshot.checkedAt < 30_000) return Promise.resolve(snapshot.provider);
  const request = (async () => {
    const options = { cache: "no-store", signal: AbortSignal.timeout(65_000) } as const;
    const query = mode === "refresh" ? "?refresh=1" : mode === "wait" ? "?refresh=pending" : "";
    let response = await fetch(path + query, options);
    if (query && response.status === 400) {
      const failure = await response.clone().json().catch(() => undefined);
      if (failure?.field === "query" && failure.operationId === "agent.adapters.antigravityCli.models.list") {
        response = await fetch(path, options);
      }
    }
    if (previewAccessDenied(response.status)) {
      snapshot = { checkedAt: Date.now(), provider: undefined };
      writePersistentPreview(previewKey, undefined);
      return undefined;
    }
    if (!response.ok) throw new Error(`Antigravity model discovery returned HTTP ${response.status}`);
    const provider = await response.json() as AntigravityCliProvider;
    if (provider.id !== antigravityCliProviderId || !Array.isArray(provider.models)) {
      throw new Error("Antigravity CLI did not return its model list");
    }
    if (provider.catalogState) {
      const cached = provider.models.length ? undefined : cachedAntigravityCliProvider();
      return cached ? { ...provider, models: cached.models } : provider;
    }
    snapshot = { checkedAt: Date.now(), provider };
    writePersistentPreview(previewKey, localCliProviderPreview(provider));
    return provider;
  })().finally(() => { pending = undefined; });
  pending = { mode, request };
  return request;
}

export async function testAntigravityCliModel(modelId: string): Promise<{ ok: boolean; text: string; sessionId: string }> {
  const response = await fetch(`${path}/test`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ modelId }), signal: AbortSignal.timeout(165_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
  if (result.modelId !== modelId || typeof result.text !== "string" || typeof result.sessionId !== "string") {
    throw new Error("Antigravity CLI did not confirm the selected model test");
  }
  return result;
}
