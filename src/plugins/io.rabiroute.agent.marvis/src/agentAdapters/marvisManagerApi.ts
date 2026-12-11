import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentManagerApiContext, MarvisOpenRequest } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { launchMarvisApp, launchMarvisUrl } from "../marvisLaunch.js";

const execute = promisify(execFile);
const appName = /^(?:Marvis(?:\s*马维斯)?|马维斯)$/i;
const configuredAppId = "Tencent.Marvis";

export function marvisStartAppIds(payload: unknown, preferredId = configuredAppId): string[] {
  return [...new Set((Array.isArray(payload) ? payload : [payload]).flatMap(record => {
    const id = typeof record?.AppID === "string" ? record.AppID.trim() : "";
    return id && (id.toLowerCase() === preferredId.toLowerCase() || appName.test(String(record?.Name ?? "").trim())) ? [id] : [];
  }))];
}

export async function detectMarvisAppIds(): Promise<string[]> {
  if (process.platform === "win32") {
    const { stdout } = await execute("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress"
    ], { windowsHide: true, timeout: getTimeoutMs("agent.marvis.discovery", 8_000), maxBuffer: 2 * 1024 * 1024 });
    return stdout.trim() ? marvisStartAppIds(JSON.parse(stdout), process.env.MARVIS_APP_ID?.trim() || configuredAppId) : [];
  }
  if (process.platform !== "darwin") return [];
  const candidates = ["/Applications", path.join(os.homedir(), "Applications")].flatMap(root =>
    ["Marvis.app", "马维斯.app"].map(name => path.join(root, name)));
  const found = await Promise.all(candidates.map(async file => (await stat(file).catch(() => undefined))?.isDirectory() ? file : undefined));
  return found.filter(file => file !== undefined);
}
export async function openMarvis(_ctx: AgentManagerApiContext, request: MarvisOpenRequest): Promise<Record<string, unknown>> {
  const appId = request.appId?.trim() || process.env.MARVIS_APP_ID?.trim() || "Tencent.Marvis";
  const url = request.url?.trim() || process.env.MARVIS_URL?.trim() || "https://marvis.qq.com/";
  if (process.platform === "win32") {
    await launchMarvisApp(appId);
    return { ok: true, mode: "desktop", target: appId, message: `已尝试打开 Marvis 应用：${appId}` };
  }

  await launchMarvisUrl(url);
  return { ok: true, mode: "url", target: url, message: `已尝试打开 Marvis 页面：${url}` };
}
export async function scanMarvisAgentAdapter(ctx: AgentManagerApiContext) {
  const warnings = ["Marvis 会话在官方应用中打开和继续。RabiRoute 支持复制提示词并打开应用。"];
  const marvisAppIds = ctx.marvisAppIds ?? await detectMarvisAppIds().catch(() => {
    warnings.push("读取系统应用目录失败。可在开始菜单或应用程序目录确认 Marvis 是否已安装。");
    return [];
  });
  if (!marvisAppIds.length && warnings.length === 1) warnings.push("系统应用目录中没有找到 Marvis，安装后可重新扫描。");
  return {
    agents: { marvis: { ...agentScanManifestFields("marvis", ctx.manifest), installed: marvisAppIds.length > 0,
      installCandidates: marvisAppIds.map(id => ({ label: id })), warnings } },
    cwdOptions: [], marvisAppIds
  };
}
