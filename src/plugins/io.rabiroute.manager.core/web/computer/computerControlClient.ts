import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { peerManagerPath } from "../../../../../ribiwebgui/src/peerManagerTarget";
import type { ComputerTarget, RegisteredComputerHost } from "./computerControlPresentation";
import type { ComputerDirectorySnapshot, ComputerSettingsSnapshot } from "./computerControlState";
import { COMPUTER_CAPTURE_TRANSPORT_HEADER } from "@shared/peerTunnelContract";

const computerCaptureTransportLabels = {
  local: "本机",
  lan: "私有网络直连",
  p2p: "P2P 直连",
  relay: "Relay 中转",
  "agent-websocket": "Agent WebSocket"
} as const;

function computerCaptureTransportLabelsFromHeader(header: string | null): string[] {
  return (header ?? "").split(",").map(value => value.trim()).flatMap(value =>
    Object.hasOwn(computerCaptureTransportLabels, value)
      ? [computerCaptureTransportLabels[value as keyof typeof computerCaptureTransportLabels]] : []);
}
function computerErrorMessage(body: Record<string, unknown>, status: number): string {
 const error = body.error;
 const reason = typeof body.message === "string" && body.message || typeof error === "string" && error || error && typeof error === "object" && typeof (error as Record<string,unknown>).message === "string" && String((error as Record<string,unknown>).message) || `请求失败：HTTP ${status}`;
 const parts = [reason, typeof body.errorCode === "string" ? body.errorCode : "", typeof body.field === "string" ? `Field: ${body.field}` : "", typeof body.repair === "string" ? body.repair : typeof body.nextAction === "string" ? body.nextAction : ""];
 return parts.filter(Boolean).join("\n");
}
function settingsPatchMatches(patch:Record<string,unknown>, settings:Record<string,unknown>):boolean {
 return Object.entries(patch).every(([key,value])=>value && typeof value === "object" && !Array.isArray(value)
  ? !!settings[key] && typeof settings[key] === "object" && !Array.isArray(settings[key]) && settingsPatchMatches(value as Record<string,unknown>,settings[key] as Record<string,unknown>)
  : JSON.stringify(value) === JSON.stringify(settings[key]));
}
export class ComputerControlRequestError extends Error { constructor(message: string, readonly status: number, readonly payload: unknown) { super(message); } }
export class ComputerControlClient {
  constructor(private readonly request: typeof fetch = globalThis.fetch.bind(globalThis), private readonly token = "") {}
  private async json(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers); if (this.token) headers.set("x-rabiroute-webgui-token", this.token);
    const response = await this.request(path, { ...init, cache: "no-store", headers });
    if ((path === "/api/computers" || path === "/api/computers?scope=local")
        && (response.status === 401 || response.status === 403)) {
      throw new ComputerControlRequestError("请检查登录状态和访问权限，然后重试。", response.status, undefined);
    }
    if (path === "/api/rabi/link-home/computer-preview" && [401, 403, 404].includes(response.status)) {
      throw new ComputerControlRequestError("无法读取已连接设备预览。", response.status, undefined);
    }
    const body = await response.json();
    if (!response.ok || (body.code !== undefined && body.code !== 0)) throw new ComputerControlRequestError(computerErrorMessage(body, response.status), response.status, body);
    return { response, body };
  }
  async list(signal: AbortSignal, scope: "all" | "local" = "all"): Promise<ComputerDirectorySnapshot> {
    // Allow the direct connection attempts and the relay fallback to finish, but
    // always let the page report an error if the directory never responds.
    const deadline = AbortSignal.timeout(scope === "local" ? 5_000 : 35_000);
    return this.readDirectory(scope === "local" ? "/api/computers?scope=local" : "/api/computers",
      AbortSignal.any([signal, deadline]));
  }
  async readWork(target: ComputerTarget, signal: AbortSignal) {
    const owner = target.ownerDeviceId || "";
    const path = peerManagerPath(owner, "/api/computers?scope=local");
    const directory = await this.readDirectory(path, AbortSignal.any([signal, AbortSignal.timeout(owner ? 35_000 : 5_000)]));
    return directory.computers.find(row => row.instanceId === target.instanceId && !row.ownerDeviceId)?.work;
  }
  async readPeerHost(ownerDeviceId: string, signal: AbortSignal): Promise<ComputerTarget | undefined> {
    const path = peerManagerPath(ownerDeviceId, "/api/computers?scope=local");
    const { computers } = await this.readDirectory(path, AbortSignal.any([signal, AbortSignal.timeout(35_000)]));
    const host = computers.find(row => row.kind === "host" && row.local && row.instanceId);
    return host && { ...host, id: `peer:${ownerDeviceId}`, ownerDeviceId, local: false };
  }
  async readRegisteredHostPreview(signal: AbortSignal): Promise<RegisteredComputerHost[]> {
    const { body } = await this.json("/api/rabi/link-home/computer-preview", { signal });
    return Array.isArray(body.data?.hosts) ? body.data.hosts : [];
  }
  private async readDirectory(path: string, signal: AbortSignal): Promise<ComputerDirectorySnapshot> {
    const { body } = await this.json(path, { signal });
    const directory = body.data as ComputerDirectorySnapshot;
    return { ...directory, computers:directory.computers.map(row=>({...row,name:row.name || (row as unknown as {hostname?:string}).hostname || (row.kind === "host" ? "未命名主机" : "未命名电脑")})) };
  }
  private path(target: ComputerTarget, suffix: string) { return peerManagerPath(target.ownerDeviceId || "", `/api/lan-agent/instances/${encodeURIComponent(target.instanceId)}${suffix}`); }
  async settings(target: ComputerTarget, signal?: AbortSignal): Promise<ComputerSettingsSnapshot> {
    const { response, body } = await this.json(this.path(target, "/computer-settings"), { signal });
    return { ...body.data, etag: response.headers.get("etag") || "" };
  }
  async saveSettings(target: ComputerTarget, patch: Record<string, unknown>, etag: string): Promise<ComputerSettingsSnapshot> {
    const committed = await this.json(this.path(target, "/computer-settings"), { method: "PATCH", headers: { "content-type": "application/json", "if-match": etag }, body: JSON.stringify(patch) });
    const applied = committed.body.data as ComputerSettingsSnapshot;
    const application = {execution:applied.execution,executionIssue:applied.executionIssue,executionRevision:applied.revision};
    try { const current=await this.settings(target);return {...current,...application,...(!settingsPatchMatches(patch,current.settings)?{readbackMismatch:true,readbackIssue:"修改已提交；回读值与本次修改不一致，请核对最新状态后再决定是否重新应用。"}:{})}; }
    catch { return {...applied,...application,etag:committed.response.headers.get("etag") || String(applied.revision || ""),readbackIssue:"设置已保存；后续读取暂未确认。请刷新读取，不要重复提交。"}; }
  }

  async resetSettings(target: ComputerTarget, paths: readonly string[], etag: string): Promise<ComputerSettingsSnapshot> {
    const committed = await this.json(this.path(target,"/computer-settings/reset"), {
      method:"POST",headers:{"content-type":"application/json","if-match":etag},body:JSON.stringify({paths})
    });
    const applied=committed.body.data as ComputerSettingsSnapshot;
    const application={execution:applied.execution,executionIssue:applied.executionIssue,executionRevision:applied.revision};
    try {
      const current=await this.settings(target);
      const raw=current.rawSettings;
      const remains=paths.some(pathname=>{
        let item:unknown=raw;
        for(const key of pathname.split(".")){if(!item||typeof item!=="object"||!Object.hasOwn(item,key))return false;item=(item as Record<string,unknown>)[key];}
        return true;
      });
      return {...current,...application,...(remains?{readbackMismatch:true,readbackIssue:"恢复默认已提交；回读仍有选中覆盖值，请核对最新状态，不要重复提交。"}:{})};
    } catch {return {...applied,...application,etag:committed.response.headers.get("etag")||String(applied.revision||""),readbackIssue:"恢复默认已提交；后续读取暂未确认。请刷新读取，不要重复提交。"};}
  }

  async action(target: ComputerTarget, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const result = await this.json(this.path(target, "/computer"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
    return result.body.data;
  }

  async deviceCardThumbnail(target: ComputerTarget, signal: AbortSignal) {
    const { body } = await this.json("/api/device-control/execute", {
      method: "POST", headers: { "content-type": "application/json" }, signal,
      body: JSON.stringify({ target: { kind: "computer", instanceId: target.instanceId, ownerDeviceId: target.ownerDeviceId || undefined },
        action: "screen.capture", maxWidth: 320, webSessionToken: browserUuid(), intent: "设备列表预览" })
    });
    return body.data as Record<string, unknown>;
  }

  async remoteDesktop(target: ComputerTarget, webSessionId: string, command: Record<string, unknown>, signal?: AbortSignal, keepalive = false): Promise<Record<string, unknown>> {
    const { body } = await this.remoteDesktopRequest(target, webSessionId, command, signal, keepalive);
    return body.data;
  }

  async remoteDesktopFrame(target: ComputerTarget, webSessionId: string, capture: Record<string, unknown>, signal: AbortSignal) {
    const { response, body } = await this.remoteDesktopRequest(target, webSessionId, { ...capture, action: "screen.capture" }, signal);
    return { image: body.data as Record<string, unknown>,
      transportLabels: computerCaptureTransportLabelsFromHeader(response.headers.get(COMPUTER_CAPTURE_TRANSPORT_HEADER)) };
  }

  async remoteDesktopVideo(target: ComputerTarget, webSessionToken: string, command: Record<string, unknown>, signal: AbortSignal) {
    const headers = new Headers({ "content-type": "application/json" });
    if (this.token) headers.set("x-rabiroute-webgui-token", this.token);
    const response = await this.request("/api/device-control/desktop-video", { method: "POST", cache: "no-store", headers, signal,
      body: JSON.stringify({ ...command, webSessionToken, target: { kind: "computer", instanceId: target.instanceId, ownerDeviceId: target.ownerDeviceId } }) });
    const transport = response.headers.get(COMPUTER_CAPTURE_TRANSPORT_HEADER);
    if (!response.ok || !response.body || (transport !== "local" && transport !== "lan" && transport !== "p2p") ||
      response.headers.get("content-type") !== "video/mp4") {
      await response.body?.cancel().catch(() => {});
      throw new Error("Direct desktop video unavailable");
    }
    return { body: response.body, transport } as const;
  }

  private remoteDesktopRequest(target: ComputerTarget, webSessionId: string, command: Record<string, unknown>, signal?: AbortSignal, keepalive = false) {
    const computer = { kind: "computer", instanceId: target.instanceId, ownerDeviceId: target.ownerDeviceId || undefined };
    const polling = command.action === "screen.capture" || command.action === "control.status";
    const batch = command.action === "input.perform";
    return this.json(batch ? this.path(target, "/computer") : "/api/device-control/execute", {
      method: "POST", headers: { "content-type": "application/json", ...(polling ? { "x-rabiroute-web-desktop-poll": "1" } : {}) },
      body: JSON.stringify({ ...command, webSessionToken: webSessionId, ...(batch ? {} : { target: computer }) }), signal, keepalive
    });
  }
}
