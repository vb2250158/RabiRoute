import type { LocalCliProvider } from "./localCliCatalog";

const path = "/api/agent-adapters/antigravityCli/models";
export const antigravityCliProviderId = "antigravityCli";

let snapshot: { checkedAt: number; provider: LocalCliProvider | undefined } | undefined;
let pending: Promise<LocalCliProvider | undefined> | undefined;

export const cachedAntigravityCliProvider = () => snapshot?.provider;

export function readAntigravityCliProvider(refresh = false): Promise<LocalCliProvider | undefined> {
  if (pending) return pending;
  if (!refresh && snapshot && Date.now() - snapshot.checkedAt < 30_000) return Promise.resolve(snapshot.provider);
  pending = (async () => {
    const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(65_000) });
    if (response.status === 404 || response.status === 401 || response.status === 403) {
      snapshot = { checkedAt: Date.now(), provider: undefined };
      return undefined;
    }
    if (!response.ok) throw new Error(`Antigravity model discovery returned HTTP ${response.status}`);
    const provider = await response.json() as LocalCliProvider;
    if (provider.id !== antigravityCliProviderId || !Array.isArray(provider.models)) {
      throw new Error("Antigravity CLI did not return its model list");
    }
    snapshot = { checkedAt: Date.now(), provider };
    return provider;
  })().finally(() => { pending = undefined; });
  return pending;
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
