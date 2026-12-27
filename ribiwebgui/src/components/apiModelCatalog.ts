import { peerManagerPath } from "../peerManagerTarget";

export type AutoDlWorkflow = { id:string; name:string; uuid:string; outputType:string; input_rules:Record<string,{type:string;required?:boolean;default?:unknown;min?:number;max?:number;min_length?:number;max_length?:number;options?:{label:string}[];accept_types?:string[]}> };
type Provider = { workflows?: AutoDlWorkflow[]; id: string; label: string; credentialMode?: string; modes?: { id: string; label: string; endpoint: string }[]; defaults: { endpoint?: string; model?: string; resourceId?: string; voice?: string; recognitionMode?: string } };
export type AdditionalApiModel = { kind: string; model: string; modelLabel?: string };
type ApiModelGrouping = { catalogReference?: boolean; catalogProvider?: string; connectionId?: string; connectionName?: string; modelLabel?: string };
export type ApiModelInvocation = "generate-text" | "synthesize" | "autodl-speech" | "transcribe" | "search" | "video-workflow";
export type ApiModelService = ApiModelGrouping & { id?: string; models?: AdditionalApiModel[]; kind: string; provider: string; name: string; model: string; endpoint: string; voice?: string; resourceId?: string; recognitionMode?: string; configured?: boolean; credentialMode?: string; invocation?: ApiModelInvocation | null; workflow?: AutoDlWorkflow };
type ApiModelCatalogView = 'configured' | 'subscriptions';
export type LoginProvider = "codex" | "workbuddy";
export type DesktopProfile = { region: "cn" | "global"; state: "signed-in" | "detected" | "expired" };
export type ApiModelCatalog = { services: ApiModelService[]; providers: Record<string, Provider[]>; view?: ApiModelCatalogView; pending?: boolean;
  workBuddyDesktop?: DesktopProfile[]; workBuddyIssue?: "signin" | "unavailable" };
export type SharedApiModelService = ApiModelGrouping & Pick<ApiModelService, "kind" | "provider" | "name" | "model" | "configured" | "invocation" | "workflow"> & { id: string; callable: boolean };

export function isApiModelProvider(id: string, credentialMode?: string) {
  return id !== "model-native" && credentialMode !== "official-login";
}

export async function requestApiModel<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok && response.status === 404) throw Object.assign(Error("HTTP_404"), { status: response.status });
  // Manager localizes response.json().message. Account recovery needs the wire
  // code (e.g. rolled back vs. unconfirmed), never a translated sentence.
  if (!response.ok) {
    const raw = await response.clone().json().catch(() => undefined);
    if (typeof raw?.message === "string" && /^MODEL_SERVICE_[A-Z0-9_]+$/.test(raw.message)) {
      throw Object.assign(Error(raw.message), { status: response.status });
    }
  }
  const body = await response.json().catch(cause => {
    if (!response.ok) throw Object.assign(Error(`HTTP_${response.status}`), { status: response.status });
    throw cause;
  });
  if (!response.ok || body.code !== 0) throw Object.assign(Error(body.message || `HTTP_${response.status}`), { status: response.status });
  return body.data as T;
}

export function readApiModelCatalog(view?: ApiModelCatalogView, signal?: AbortSignal) {
  return requestApiModel<ApiModelCatalog>(`/api/model-services/api-models${view ? `?view=${view}` : ''}`, signal && { signal, cache: "no-store" });
}

export function apiModelServicePreviews(services: ApiModelService[]): ApiModelService[] {
  return services.map(({ id, kind, provider, name, model, credentialMode, catalogProvider, connectionId, connectionName, modelLabel, catalogReference }) => ({
    id, kind, provider, name, model, credentialMode, catalogProvider, connectionId, connectionName, modelLabel, catalogReference, endpoint: ""
  }));
}

/** Browsable catalog only. Editing still requires the live settings response. */
export function apiModelCatalogPreview({ view, services, providers }: ApiModelCatalog): ApiModelCatalog {
  return {
    view,
    services: apiModelServicePreviews(services),
    providers: Object.fromEntries(Object.entries(providers).map(([kind, list]) =>
      [kind, list.map(({ id, label, credentialMode }) => ({ id, label, credentialMode, defaults: {} }))]))
  };
}

export function readSharedApiModels(deviceId: string, kind: string, signal: AbortSignal) {
  const query = new URLSearchParams({ kind });
  return requestApiModel<{ services: SharedApiModelService[] }>(
    peerManagerPath(deviceId, "/api/model-services/shared?" + query), { signal, cache: "no-store" });
}
