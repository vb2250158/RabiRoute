export type LocalCliProvider = {
  id: string;
  label: string;
  installUrl: string;
  installed: boolean;
  ready?: boolean;
  models: { id: string; label: string }[];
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

let cachedProviders: LocalCliProvider[] | undefined;
let detection: Promise<LocalCliProvider[]> | undefined;
export const cachedLocalCliProviders = () => cachedProviders;

export function readLocalCliProviders(refresh = false, readLatest = false): Promise<LocalCliProvider[]> {
  if (!refresh && !readLatest && cachedProviders) return Promise.resolve(cachedProviders);
  if (detection) return detection;
  detection = (async () => {
    const response = await fetch(`/api/video/v2/cli${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`CLI discovery returned HTTP ${response.status}`);
    const { providers } = await response.json();
    if (!Array.isArray(providers)) throw new Error("CLI discovery did not return a provider list");
    cachedProviders = providers;
    return providers;
  })().finally(() => { detection = undefined; });
  return detection;
}
