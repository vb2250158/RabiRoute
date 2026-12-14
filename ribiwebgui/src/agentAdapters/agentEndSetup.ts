import { peerManagerPath } from "../peerManagerTarget";

export const agentSetupKinds = ["hooks", "mcp", "quota"] as const;
export type AgentEndSetupKind = typeof agentSetupKinds[number];
const setupStates = ["ready", "missing", "unsupported", "approval_required", "restart_required", "failed", "unchecked"] as const;
type SetupState = typeof setupStates[number];
const failureLabels = {
  owner_unavailable: "未找到运行中的服务", authorization_required: "需重新授权", access_denied: "无权检查",
  not_loaded: "插件未加载", disabled: "插件已停用", load_failed: "插件加载失败", ambiguous: "检测到重复插件",
  script_mismatch: "脚本版本不一致", inventory_failed: "插件清单读取失败", timeout: "检查超时"
} as const;
export type AgentEndSetupItem = { state: SetupState; reason?: keyof typeof failureLabels; canInstall?: true };
export type AgentEndSetupStatus = Partial<Record<AgentEndSetupKind, AgentEndSetupItem>>;
export type AgentEndSetupRead =
  | { status: "ready"; agents: ReadonlyMap<string, AgentEndSetupStatus>; installed: ReadonlySet<string>; hasPresence: boolean }
  | { status: "unavailable" | "denied" | "timeout" | "failed" };

const labels = {
  hooks: { ready: "已安装", missing: "未安装" },
  mcp: { ready: "已配置", missing: "未配置" },
  quota: { ready: "已接入", missing: "未接入" }
} as const;
const common = {
  unsupported: "未提供检查", approval_required: "等待编辑器批准", restart_required: "等待重启",
  failed: "检查失败", unavailable: "此电脑版本未提供检查", denied: "无权检查", timeout: "检查超时",
  unchecked: "未探测", loading: "正在检查", offline: "电脑离线", unreachable: "无法读取电脑状态", instance: "此实例未提供检查", missingResult: "插件未返回检查结果"
} as const;

export function agentSetupLabel(kind: AgentEndSetupKind, item: AgentEndSetupItem | undefined,
  source: AgentEndSetupRead | undefined, machine: "online" | "offline" | "unknown", host: boolean) {
  if (machine === "offline") return common.offline;
  if (machine === "unknown") return common.unreachable;
  if (!host) return common.instance;
  if (!source) return common.loading;
  if (source.status !== "ready") return common[source.status];
  if (!item) return common.missingResult;
  if (item.state === "failed" && item.reason) return failureLabels[item.reason];
  return item.state === "ready" || item.state === "missing" ? labels[kind][item.state] : common[item.state];
}

export function installableAgentSetup(status: AgentEndSetupStatus | undefined): AgentEndSetupKind[] {
  return agentSetupKinds.filter(kind => status?.[kind]?.state === "missing" && status[kind]?.canInstall === true);
}

/** A click only requests the owner to fill the confirmed gaps. The caller must reread status. */
export async function installAgentEndSetup(request: typeof fetch, provider: string, kinds: readonly AgentEndSetupKind[], headers: Record<string, string>) {
  const response = await request(`/api/agent-adapters/setup/${encodeURIComponent(provider)}`, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(60_000),
    headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ kinds })
  });
  return response.ok && (await response.json()).code === 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Only the corresponding Manager can report the state of a host adapter. No scan or writes. */
export async function readAgentEndSetup(request: typeof fetch, owner: string, headers: Record<string, string>, signal: AbortSignal, cached = false): Promise<AgentEndSetupRead> {
  const deadline = AbortSignal.timeout(12_000);
  try {
    const response = await request(peerManagerPath(owner, cached ? "/api/agent-adapters/setup?cached=1" : "/api/agent-adapters/setup"), {
      signal: AbortSignal.any([signal, deadline]), headers, cache: "no-store"
    });
    if (response.status === 404 || response.status === 501) return { status: "unavailable" };
    if (response.status === 401 || response.status === 403) return { status: "denied" };
    if (!response.ok) return { status: "failed" };
    const body = await response.json();
    if (body.code !== 0 || !record(body.data?.agents)) return { status: "failed" };
    const agents = new Map<string, AgentEndSetupStatus>();
    const installed = new Set<string>();
    const hasPresence = body.data.presenceVersion === 1;
    for (const [provider, value] of Object.entries(body.data.agents)) {
      if (!record(value)) continue;
      if (hasPresence && value.installed === true) installed.add(provider);
      const result: AgentEndSetupStatus = {};
      for (const kind of agentSetupKinds) {
        const item = value[kind];
        if (!record(item) || !setupStates.some(state => state === item.state)) continue;
        const reason = item.state === "failed" && typeof item.reason === "string" && Object.hasOwn(failureLabels, item.reason)
          ? item.reason as keyof typeof failureLabels : undefined;
        result[kind] = { state: item.state as SetupState, ...(reason ? { reason } : {}),
          ...(!owner && installed.has(provider) && kind === "mcp" && item.state === "missing" && item.canInstall === true ? { canInstall: true } : {}) };
      }
      agents.set(provider, result);
    }
    return { status: "ready", agents, installed, hasPresence };
  } catch (error) {
    signal.throwIfAborted();
    return { status: deadline.aborted ? "timeout" : "failed" };
  }
}
