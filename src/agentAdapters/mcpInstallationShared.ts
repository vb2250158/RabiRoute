import path from "node:path";
import { createHash } from "node:crypto";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";

/**
 * 写入 Agent 端 MCP 配置的那一项。键名固定 `rabi`，内容由安装器构造，
 * 由 Agent 端按自身格式序列化；共享层不认识各家的配置文件形态。
 */
export type ManagedMcpEntry = {
  transport: "stdio" | "streamable-http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
};

export type McpInstallResult = { message: string; changed: boolean };

/** 归属标记。卸载只删带这个标记的项，用户手配的同名项不动。 */
export const MANAGED_MCP_MARKER = "_rabiManaged";

const pending = new Map<string, Promise<McpInstallResult>>();

/**
 * 每台 Agent 端调用这一层，自己负责读文件、写文件、校验回执。
 * 这里只做去重、串行化与审计，与 `runHookInstallation` 同构。
 */
export function runMcpInstallation(
  rootDir: string,
  type: string,
  operation: () => Promise<McpInstallResult>,
): Promise<McpInstallResult> {
  const key = `${path.resolve(rootDir)}:${type}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const work = operation().then(result => {
    recordDataMutationAudit({ group: "config", event: result.changed ? "agent_mcp_updated" : "agent_mcp_unchanged",
      owner: "agent-mcp-installer", action: "update-mcp", dataSource: { kind: "file", id: `plugins/rabi-${type}-mcp` },
      target: { type: "agent", id: type }, outcome: "committed" });
    return result;
  }, error => {
    recordDataMutationAudit({ group: "config", event: "agent_mcp_update_failed", owner: "agent-mcp-installer", action: "update-mcp",
      dataSource: { kind: "file", id: `plugins/rabi-${type}-mcp` }, target: { type: "agent", id: type }, outcome: "failed", error });
    throw error;
  }).finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}

/** 稳定指纹：键顺序无关，用来判断「已装的还是不是同一份」。 */
export function mcpEntryFingerprint(entry: ManagedMcpEntry): string {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== MANAGED_MCP_MARKER)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, normalize(item)]));
    }
    return value;
  };
  return createHash("sha256").update(JSON.stringify(normalize(entry))).digest("hex");
}

/** 这一项是不是本机写的。只认显式标记，不靠内容猜测。 */
export function isManagedMcpEntry(value: unknown): boolean {
  return Boolean(value) && typeof value === "object"
    && (value as Record<string, unknown>)[MANAGED_MCP_MARKER] === true;
}

/** 构造 stdio 项：Node 走安装版自带 node.exe，入口是安装包里的 knowledge-mcp.mjs。 */
export function buildStdioMcpEntry(
  nodeExe: string,
  knowledgeMcpEntry: string,
  env: Record<string, string> = {},
): ManagedMcpEntry & { [MANAGED_MCP_MARKER]: true } {
  return { [MANAGED_MCP_MARKER]: true, transport: "stdio", command: nodeExe, args: [knowledgeMcpEntry],
    ...(Object.keys(env).length > 0 ? { env } : {}) };
}
