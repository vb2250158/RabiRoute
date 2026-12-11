import type { MetaPayload } from "./types";
import { DEFAULT_AGENT_DELIVERY_MODE, isAgentDeliveryMode } from "@shared/agentDeliveryTarget";
import { rabiLinkModelScope, rabiLinkModelServices } from "@shared/rabiLinkModelServices";

export const rabiLinkTabs = [
  { id: "computer", label: "设备列表" },
  { id: "history", label: "操控记录" },
  { id: "instructions", label: "操控指令列表" },
  { id: "home", label: "已连接设备" },
  { id: "agents", label: "节点管理" },
  { id: "config", label: "配置" }
] as const;

export function rabiLinkTab(value: unknown, path: string) {
  return rabiLinkTabs.find(tab => tab.id === value)?.id ?? (path === "/rabilink" ? "home" : "computer");
}

/** The Relay management page lives at /manage on the configured server origin.
 * Never carry credentials, query strings or fragments into a browser navigation. */
export function rabiLinkManagementUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") return "";
    return new URL("/manage", url.origin).href;
  } catch { return ""; }
}

export type RabiLinkDraft = ReturnType<typeof rabiLinkDraftFromMeta>;
export function rabiLinkDraftFromMeta(meta: MetaPayload) {
  const relay = meta.rabiLinkRelay;
  return {
    rabiName: meta.rabiName || meta.computerName || "",
    maxFileMiB: meta.agentUploads?.maxFileMiB ?? 2048,
    agentDeliveryMode: meta.agentDeliveryMode ?? DEFAULT_AGENT_DELIVERY_MODE,
    enabled: relay?.enabled === true,
    provideModelServices: relay?.provideModelServices !== false,
    modelScope: rabiLinkModelScope(relay?.modelScope),
    modelOverrides: { ...relay?.modelOverrides },
    modelCategoryScope: { ...relay?.modelCategoryScope },
    url: relay?.url || "",
    token: "",
    deviceId: relay?.deviceId || meta.computerName || "",
    claimWaitMs: relay?.claimWaitMs ?? 60000,
    replyIdleTimeoutMs: relay?.replyIdleTimeoutMs ?? 60000,
    speechServiceUrl: relay?.speechServiceUrl || "",
    speechServiceMode: relay?.speechServiceMode ?? (relay?.speechServiceUrl && relay.speechServiceUrl.replace(/\/+$/, "") !== "http://127.0.0.1:8781" ? "configured" : "managed") as "managed" | "configured"
  };
}

export function rabiLinkIdentityPatch(draft: RabiLinkDraft, baseline?: RabiLinkDraft) {
  const { rabiName, maxFileMiB, agentDeliveryMode, token, ...relay } = draft;
  const changedServices = rabiLinkModelServices.filter(id => relay.modelScope[id] !== baseline?.modelScope[id]);
  const changedModels = Object.entries(relay.modelOverrides).filter(([id, enabled]) => enabled !== baseline?.modelOverrides[id]);
  const changedCategories = Object.entries(relay.modelCategoryScope).filter(([id, enabled]) =>
    enabled !== baseline?.modelCategoryScope[id as keyof typeof relay.modelCategoryScope]);
  return {
    rabiName: baseline?.rabiName === rabiName ? undefined : rabiName,
    agentDeliveryMode: baseline?.agentDeliveryMode === agentDeliveryMode ? undefined : agentDeliveryMode,
    agentUploads: baseline?.maxFileMiB === maxFileMiB ? undefined : { maxFileMiB: Number(maxFileMiB) },
    rabiLinkRelay: {
      enabled: baseline?.enabled === relay.enabled ? undefined : relay.enabled,
      url: baseline?.url === relay.url ? undefined : relay.url,
      deviceId: baseline?.deviceId === relay.deviceId ? undefined : relay.deviceId,
      provideModelServices: baseline?.provideModelServices === relay.provideModelServices ? undefined : relay.provideModelServices,
      ...(changedServices.length ? { modelScope: Object.fromEntries(changedServices.map(id => [id, relay.modelScope[id]])) } : {}),
      ...(changedModels.length ? { modelOverrides: Object.fromEntries(changedModels) } : {}),
      ...(changedCategories.length ? { modelCategoryScope: Object.fromEntries(changedCategories) } : {}),
      claimWaitMs: baseline?.claimWaitMs === relay.claimWaitMs ? undefined : Number(relay.claimWaitMs),
      replyIdleTimeoutMs: baseline?.replyIdleTimeoutMs === relay.replyIdleTimeoutMs ? undefined : Number(relay.replyIdleTimeoutMs),
      speechServiceUrl: baseline?.speechServiceUrl === relay.speechServiceUrl ? undefined : relay.speechServiceUrl,
      speechServiceMode: baseline?.speechServiceMode === relay.speechServiceMode && baseline?.speechServiceUrl === relay.speechServiceUrl ? undefined : relay.speechServiceMode,
      ...(token.trim() ? { token: token.trim() } : {})
    }
  };
}

export async function saveRabiLinkIdentity(meta: MetaPayload, patch: object) {
  const response = await fetch("/api/rabi/identity", {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify(patch)
  });
  const body = await response.json();
  if (!response.ok || body.code !== 0 || !body.data) throw new Error(body.message || "保存失败");
  const { token: _token, ...relay } = body.data.rabiLinkRelay || {};
  meta.rabiName = body.data.rabiName;
  meta.rabiGuid = body.data.rabiGuid;
  meta.agentUploads = body.data.agentUploads;
  if (isAgentDeliveryMode(body.data.agentDeliveryMode)) meta.agentDeliveryMode = body.data.agentDeliveryMode;
  meta.rabiLinkRelay = relay;
}
