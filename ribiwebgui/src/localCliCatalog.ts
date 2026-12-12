import { previewAccessDenied, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "./readPreviewCache";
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
const legacyWorkbenchPreviewKey = ["workbench", "models", "local-cli"];
type CliTextModelPreview = Pick<LocalCliProvider, "id" | "label" | "ready" | "workbenchTextModel" | "defaultModel" | "models">;
const memoryFreshMs = 30_000;
let latest: { providers: LocalCliProvider[]; at: number } | undefined;
let detection: { refresh: boolean; promise: Promise<LocalCliProvider[]> } | undefined;
const freshProviders = () => latest && Date.now() - latest.at < memoryFreshMs ? latest.providers : undefined;
export const cachedLocalCliProviders = () => freshProviders()
  ?? readPreview<LocalCliProvider[]>(previewKey)
  ?? readPersistentPreview<LocalCliProvider[]>(previewKey);

// Older Workbench builds stored a narrower row without install or image-model fields.
export const cachedLocalCliTextProviders = () => cachedLocalCliProviders()
  ?? readPersistentPreview<CliTextModelPreview[]>(legacyWorkbenchPreviewKey);

function clearLegacyWorkbenchPreview() {
  writePreview(legacyWorkbenchPreviewKey, undefined);
  writePersistentPreview(legacyWorkbenchPreviewKey, undefined);
}

/** Keep the public-facing catalog fields, omitting discovery diagnostics and host paths. */
export function localCliProviderPreview(provider: LocalCliProvider): LocalCliProvider {
  return {
    id: provider.id, label: provider.label, installUrl: provider.installUrl, installed: provider.installed,
    ready: provider.ready, workbenchTextModel: provider.workbenchTextModel, defaultModel: provider.defaultModel,
    models: provider.models.map(({ id, label, desktopAuthorized, workspaceAvailable }) => ({
      id, label, desktopAuthorized, workspaceAvailable,
    })),
    imageModels: provider.imageModels?.map(({ id, label }) => ({ id, label })),
  };
}

export async function readPeerCliProviders(deviceId: string, signal: AbortSignal, fetchImpl = fetch): Promise<LocalCliProvider[]> {
  const response = await fetchImpl(peerManagerPath(deviceId, "/api/video/v2/cli"), { cache: "no-store", signal });
  if (!response.ok) throw Object.assign(new Error(`CLI discovery returned HTTP ${response.status}`), { status: response.status });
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
        writePersistentPreview(previewKey, undefined);
        writePreview(previewKey, undefined);
        clearLegacyWorkbenchPreview();
      }
      throw Object.assign(new Error(`CLI discovery returned HTTP ${response.status}`), { status: response.status });
    }
    const { providers } = await response.json();
    if (!Array.isArray(providers)) throw new Error("CLI discovery did not return a provider list");
    latest = { providers, at: Date.now() };
    writePreview(previewKey, undefined);
    writePersistentPreview(previewKey, providers.map(localCliProviderPreview));
    clearLegacyWorkbenchPreview();
    return providers;
  })().finally(() => { detection = undefined; });
  detection = { refresh, promise };
  return promise;
}
