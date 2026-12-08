import { previewAccessDenied, readPreview, writePreview } from "./readPreviewCache";
import { peerManagerPath } from "./peerManagerTarget";

export type LocalCliProvider = {
  id: string;
  label: string;
  installUrl: string;
  installed: boolean;
  ready?: boolean;
  workbenchTextModel?: 1;
  refreshError?: string;
  defaultModel?: string;
  models: { id: string; label: string; desktopAuthorized?: boolean; workspaceAvailable?: boolean }[];
  imageModels?: { id: string; label: string }[];
};

export function localCliImageOptions(providers: readonly LocalCliProvider[]) {
  return providers.flatMap(provider => (provider.imageModels ?? []).map(model => ({
    id: `cli:${provider.id}:${model.id}`,
    modelId: model.id,
    label: model.label,
    provider: provider.label,
    sourceUrl: provider.installUrl,
  })));
}

export const localCliCatalogRoute = {
  path: "/model-services",
  query: { tab: "llm", section: "local-cli" },
};

const previewKey = ["local-cli-providers"];
const memoryFreshMs = 30_000;
let latest: { providers: LocalCliProvider[]; at: number } | undefined;
let detection: { refresh: boolean; promise: Promise<LocalCliProvider[]> } | undefined;
const freshProviders = () => latest && Date.now() - latest.at < memoryFreshMs ? latest.providers : undefined;
export const cachedLocalCliProviders = () => freshProviders() ?? readPreview<LocalCliProvider[]>(previewKey);

export async function readPeerCliProviders(deviceId: string, signal: AbortSignal): Promise<LocalCliProvider[]> {
  const response = await fetch(peerManagerPath(deviceId, "/api/video/v2/cli"), { cache: "no-store", signal });
  if (!response.ok) throw new Error(`CLI discovery returned HTTP ${response.status}`);
  const { providers } = await response.json();
  if (!Array.isArray(providers)) throw new Error("CLI discovery did not return a provider list");
  return providers;
}

async function fetchLocalCliCatalog(refresh: boolean): Promise<Response> {
  const url = `/api/video/v2/cli${refresh ? "?refresh=1" : ""}`;
  const request = () => fetch(url, { cache: "no-store", signal: AbortSignal.timeout(45_000) });
  const response = await request().catch((error: unknown) => {
    if (error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")) return undefined;
    throw error;
  });
  if (response && ![408, 502, 503, 504].includes(response.status)) return response;
  await response?.body?.cancel().catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 500));
  return request();
}

export function readLocalCliProviders(refresh = false, readLatest = false): Promise<LocalCliProvider[]> {
  if (detection) {
    const { promise, refresh: forceInProgress } = detection;
    if (!refresh || forceInProgress) return promise;
    return promise.catch(() => {}).then(() => readLocalCliProviders(true));
  }
  const cached = freshProviders();
  if (!refresh && !readLatest && cached) return Promise.resolve(cached);
  const promise = (async () => {
    const response = await fetchLocalCliCatalog(refresh);
    if (!response.ok) {
      if (previewAccessDenied(response.status)) {
        latest = undefined;
        writePreview(previewKey, undefined);
      }
      throw new Error(`CLI discovery returned HTTP ${response.status}`);
    }
    const { providers } = await response.json();
    if (!Array.isArray(providers)) throw new Error("CLI discovery did not return a provider list");
    latest = { providers, at: Date.now() };
    writePreview(previewKey, providers);
    return providers;
  })().finally(() => { detection = undefined; });
  detection = { refresh, promise };
  return promise;
}
