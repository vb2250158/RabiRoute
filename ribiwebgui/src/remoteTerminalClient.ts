import { peerManagerPath } from "./peerManagerTarget";

export type RemoteTerminal = { terminalId: string; shell: "cmd" | "powershell" | "zsh" | "bash" | "sh"; cwd: string; state: string; pid?: number; createdAt: string; nextInputSequence: number; exitCode?: number };
const remoteShellLabels: Record<string, string> = { cmd: "CMD", powershell: "PowerShell", zsh: "Zsh", bash: "Bash", sh: "Shell" };
export const remoteShellLabel = (shell: string) => remoteShellLabels[shell] || shell;
export function supportsTerminalCommands(version?: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/.exec(version?.trim() || "");
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major > 0 || minor > 4 || (minor === 4 && patch >= 55);
}

export function terminalStateLabel(state: string): string {
  return ({ starting: "正在启动", running: "运行中", closing: "正在结束", exited: "已退出" } as Record<string, string>)[state] ?? "状态待确认";
}
export type TerminalEvent = { sequence: number; type: string; data?: string; exitCode?: number };

export class RemoteTerminalClient {
  private readonly base: string;
  constructor(instanceId: string, private readonly token: string, private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis), ownerDeviceId = "") {
    this.base = peerManagerPath(ownerDeviceId, `/api/lan-agent/instances/${encodeURIComponent(instanceId)}/terminals`);
  }
  private headers() { return { "x-rabiroute-webgui-token": this.token, "content-type": "application/json" }; }
  async request<T>(body?: Record<string, unknown>): Promise<T> {
    const response = await this.fetcher(this.base, { method: body ? "POST" : "GET", headers: this.headers(), cache: "no-store", ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    if (!response.ok || result.code !== 0) throw new Error(result.message || `请求失败：HTTP ${response.status}`);
    return result.data as T;
  }
  async events(terminalId: string, signal: AbortSignal, receive: (event: TerminalEvent) => void): Promise<void> {
    const response = await this.fetcher(`${this.base}/${encodeURIComponent(terminalId)}/events`, { headers: this.headers(), cache: "no-store", signal });
    if (!response.ok || !response.body) throw new Error("终端输出连接失败，请查询会话后重新打开。");
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        if (buffer.length > 1048576) throw new Error("终端输出帧过大，已停止读取。");
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          for (const line of block.split("\n")) if (line.startsWith("data: ")) receive(JSON.parse(line.slice(6)) as TerminalEvent);
        }
      }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}
