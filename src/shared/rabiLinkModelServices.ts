export const rabiLinkModelServices = ["tts", "asr", "workbench"] as const;
export type RabiLinkModelService = typeof rabiLinkModelServices[number];
export type RabiLinkModelScope = Record<RabiLinkModelService, boolean>;
export type RabiLinkModelOverrides = Record<string, boolean>;
export const rabiLinkModelCategories = ["llm", "tts", "asr", "speaker", "image", "video", "search"] as const;
export type RabiLinkModelCategory = typeof rabiLinkModelCategories[number];
export type RabiLinkModelCategoryScope = Partial<Record<RabiLinkModelCategory, boolean>>;
export type RabiLinkModelSettings = {
  provideModelServices?: boolean;
  modelScope?: Partial<RabiLinkModelScope>;
  modelOverrides?: RabiLinkModelOverrides;
  modelCategoryScope?: RabiLinkModelCategoryScope;
};

export function rabiLinkModelCategoryEnabled(scope: RabiLinkModelCategoryScope | undefined, category: string): boolean {
  return scope?.[category as RabiLinkModelCategory] !== false;
}

export function rabiLinkModelOverrideKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

export function isRabiLinkModelOverrideKey(key: string): boolean {
  const separator = key.indexOf(":");
  return separator > 0 && rabiLinkModelCategories.some(category => key.slice(0, separator) === category)
    && /^[^\u0000-\u001f\u007f]{1,300}$/u.test(key.slice(separator + 1));
}

export function rabiLinkModelServiceForCategory(category: RabiLinkModelCategory): RabiLinkModelService | undefined {
  if (category === "speaker") return "asr";
  if (category === "image" || category === "video") return "workbench";
  if (category === "tts" || category === "asr") return category;
}

export function rabiLinkModelPreference(settings: RabiLinkModelSettings, service: RabiLinkModelService | undefined, key: string): boolean {
  return settings.modelOverrides?.[key] ?? (!service || settings.modelScope?.[service] !== false);
}

export function rabiLinkModelSharingEnabled(settings: RabiLinkModelSettings, service: RabiLinkModelService | undefined, key: string): boolean {
  return settings.provideModelServices !== false
    && rabiLinkModelCategoryEnabled(settings.modelCategoryScope, key.split(":", 1)[0]!)
    && rabiLinkModelPreference(settings, service, key);
}

export function rabiLinkCategoryModelSharingEnabled(settings: RabiLinkModelSettings, category: RabiLinkModelCategory, id: string): boolean {
  return rabiLinkModelSharingEnabled(settings, rabiLinkModelServiceForCategory(category), rabiLinkModelOverrideKey(category, id));
}

export function rabiLinkModelScope(scope?: Partial<RabiLinkModelScope>): RabiLinkModelScope {
  return { tts: scope?.tts !== false, asr: scope?.asr !== false, workbench: scope?.workbench !== false };
}

export function providesRabiLinkModel(settings: RabiLinkModelSettings, service: RabiLinkModelService): boolean {
  if (settings.provideModelServices === false) return false;
  const categories = service === "workbench" ? ["image", "video"] : [service];
  return categories.some(category => rabiLinkModelCategoryEnabled(settings.modelCategoryScope, category)
    && (settings.modelScope?.[service] !== false || Object.entries(settings.modelOverrides ?? {}).some(([key, enabled]) =>
      enabled && key.startsWith(`${category}:`))));
}

export function rabiLinkSpeechCatalogScope(settings: RabiLinkModelSettings): readonly ("tts" | "asr" | "speaker")[] {
  const scope: ("tts" | "asr" | "speaker")[] = (["tts", "asr"] as const).filter(service => providesRabiLinkModel(settings, service));
  if (settings.provideModelServices !== false && rabiLinkModelCategoryEnabled(settings.modelCategoryScope, "speaker")
    && (settings.modelScope?.asr !== false || Object.entries(settings.modelOverrides ?? {}).some(([key, enabled]) =>
      enabled && key.startsWith("speaker:")))) scope.push("speaker");
  return scope;
}

export function rabiLinkSpeechModelRequest(path: string): "tts" | "asr" | "catalog" | undefined {
  let pathname = new URL(path, "http://localhost").pathname;
  try { pathname = decodeURIComponent(pathname).replace(/\/+$/, ""); }
  catch { return; }
  if (["/v1/audio/speech", "/api/speech/tts", "/api/v1/services/audio/tts/SpeechSynthesizer"].includes(pathname)) return "tts";
  if (["/v1/audio/transcriptions", "/v1/archive/transcriptions", "/v1/audio-streams/rabilink/start", "/api/speech/asr", "/api/v1/services/audio/asr/transcription"].includes(pathname)) return "asr";
  if (["/v1/capabilities", "/api/speech/models", "/v1/models"].includes(pathname) || pathname.startsWith("/v1/models/")) return "catalog";
}

export function allowsRabiLinkSpeechModelRequest(settings: RabiLinkModelSettings, path: string): boolean {
  const service = rabiLinkSpeechModelRequest(path);
  if (service === "catalog") return rabiLinkSpeechCatalogScope(settings).length > 0;
  return !service || providesRabiLinkModel(settings, service);
}

/** Feature requests may prepare an installed engine. Probes, events and active stream I/O never launch it. */
export function speechRequestNeedsEngine(method: string, path: string): boolean {
  const pathname = new URL(path, "http://localhost").pathname;
  if (method === "GET") return pathname === "/v1/models";
  return method === "POST"
    && ["/v1/audio/speech", "/v1/audio/transcriptions", "/v1/archive/transcriptions", "/v1/audio-streams/rabilink/start", "/v1/playback/audio"].includes(pathname);
}

export function isNewRabiLinkWorkbenchModelRequest(pathname: string, method: string): boolean {
  const route = pathname.replace(/\/+$/, "");
  return route.startsWith("/api/video/models/")
    || route === "/api/video/models"
    || route.startsWith("/api/video/compute/runtime/")
    || ["/api/video/compute/status", "/api/video/compute/events"].includes(route)
    || (method === "POST" && ["/api/video/compute/jobs", "/api/video/compute/assets"].includes(route));
}
