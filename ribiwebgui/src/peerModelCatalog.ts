type Source = "cli" | "antigravity" | "speech";
const endpoint = "/api/rabilink/peer/model-catalog";

export async function readPeerModelCatalogScope(deviceId: string, signal: AbortSignal): Promise<string | undefined> {
  const response = await fetch(endpoint + "?" + new URLSearchParams({ deviceId }), { cache: "no-store", signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) return;
    throw Object.assign(new Error(`Remote model identity returned HTTP ${response.status}`), { status: response.status });
  }
  const { scope } = await response.json();
  if (typeof scope === "string" && /^[a-f0-9]{64}$/.test(scope)) return scope;
}

/** Use the original catalog decoders with an authorized, target-fenced body. */
export function scopedPeerModelCatalog(deviceId: string, source: Source, scope: string, signal: AbortSignal): typeof fetch {
  return async () => {
    const response = await fetch(endpoint + "?" + new URLSearchParams({ deviceId, source, scope }), { cache: "no-store", signal });
    if (!response.ok) return response;
    const result = await response.json();
    if (result.scope !== scope || !Object.hasOwn(result, "data")) {
      throw Object.assign(new Error("Remote model scope changed."), { status: 409 });
    }
    return Response.json(result.data);
  };
}
