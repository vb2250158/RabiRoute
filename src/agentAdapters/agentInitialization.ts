import path from "node:path";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";

/**
 * Agent 端初始化扩展点。
 *
 * Rabi 只负责调度与记录；每个 Agent 插件在自己的 `createManager` 里描述本端支持哪些能力、
 * 怎么探测、怎么装、怎么卸。`start()` 里调用 `runAgentInitialization` 做后台自动初始化，
 * operation 表里注册同一批步骤供 setup 界面手动调用。
 *
 * 与 `runHookInstallation` / `runMcpInstallation` 的关系：那两个是单类能力的写入边界（去重、
 * 串行、审计），本文件是跨能力调度。单步内部仍应走各自的边界函数。
 */

export type AgentSetupKind = "hooks" | "mcp" | "ui" | "integration";

/** 跑一次自动初始化时的固定顺序：先挂 hook，再挂 MCP，其余随后。 */
export const agentSetupOrder: readonly AgentSetupKind[] = ["hooks", "mcp", "ui", "integration"];

export type AgentSetupState =
  | { state: "unsupported" }
  /** 本机没装这个 Agent 端；跳过，不是失败。 */
  | { state: "absent" }
  | { state: "installed"; fingerprint?: string; requiresRestart?: boolean }
  | { state: "missing"; reason?: string }
  | { state: "outdated"; fingerprint?: string; requiresRestart?: boolean }
  | { state: "failed"; message: string };

export type AgentSetupChange = {
  changed: boolean;
  message: string;
  /** 写入后必须重启该 Agent 端才生效；状态里要显示「待重启」，不得宣称已可用。 */
  requiresRestart?: boolean;
};

export type AgentSetupStep = {
  kind: AgentSetupKind;
  /** 本机是否装了这个 Agent 端。false 时整步跳过，不记失败。 */
  detect(): Promise<boolean>;
  status(): Promise<AgentSetupState>;
  install(): Promise<AgentSetupChange>;
  uninstall?(): Promise<AgentSetupChange>;
};

export type AgentSetupOutcome = {
  kind: AgentSetupKind;
  action: "skipped" | "unchanged" | "installed" | "failed";
  message: string;
  requiresRestart?: boolean;
};

/** 关掉后台自动初始化的环境开关，值取 `off`。手动入口不受影响。 */
export function agentAutoSetupDisabled(): boolean {
  return (process.env.RABI_AGENT_AUTOSETUP ?? "").trim().toLowerCase() === "off";
}

/**
 * 依次跑若干能力的自动初始化。
 *
 * 硬约束：
 * - 单步失败只记录并继续，不中断后续步骤，也不让适配器不可用。
 * - `detect` 为假直接跳过，不写审计的 failed。
 * - `status` 已是 installed 且指纹一致时不重装，返回 unchanged。
 */
export async function runAgentInitialization(options: Readonly<{
  type: string;
  rootDir: string;
  steps: readonly AgentSetupStep[];
  signal?: AbortSignal;
}>): Promise<AgentSetupOutcome[]> {
  const outcomes: AgentSetupOutcome[] = [];
  const ordered = [...options.steps].sort(
    (a, b) => agentSetupOrder.indexOf(a.kind) - agentSetupOrder.indexOf(b.kind),
  );

  for (const step of ordered) {
    if (options.signal?.aborted) break;
    const audit = (event: string, outcome: "committed" | "failed", error?: unknown) => {
      recordDataMutationAudit({ group: "config", event, owner: "agent-initialization", action: `initialize-${step.kind}`,
        dataSource: { kind: "file", id: path.resolve(options.rootDir) },
        target: { type: "agent", id: options.type }, outcome, ...(error === undefined ? {} : { error }) });
    };

    try {
      if (!(await step.detect())) {
        outcomes.push({ kind: step.kind, action: "skipped", message: "本机未检测到该 Agent 端。" });
        continue;
      }
      const before = await step.status();
      if (before.state === "unsupported" || before.state === "absent") {
        outcomes.push({ kind: step.kind, action: "skipped", message: "该 Agent 端不支持此能力。" });
        continue;
      }
      if (before.state === "installed") {
        outcomes.push({ kind: step.kind, action: "unchanged", message: "已安装且指纹一致。",
          ...(before.requiresRestart ? { requiresRestart: true } : {}) });
        continue;
      }
      const change = await step.install();
      audit(change.changed ? `agent_${step.kind}_initialized` : `agent_${step.kind}_unchanged`, "committed");
      outcomes.push({ kind: step.kind, action: change.changed ? "installed" : "unchanged",
        message: change.message, ...(change.requiresRestart ? { requiresRestart: true } : {}) });
    } catch (error) {
      audit(`agent_${step.kind}_initialize_failed`, "failed", error);
      outcomes.push({ kind: step.kind, action: "failed",
        message: error instanceof Error ? error.message : String(error) });
    }
  }

  return outcomes;
}

/** setup 界面用：只读汇总，不触碰任何文件。 */
export async function inspectAgentSetup(options: Readonly<{
  type: string;
  steps: readonly AgentSetupStep[];
}>): Promise<Record<AgentSetupKind, AgentSetupState>> {
  const entries = await Promise.all(options.steps.map(async step => {
    try {
      return [step.kind, (await step.detect()) ? await step.status() : { state: "absent" } as AgentSetupState] as const;
    } catch (error) {
      return [step.kind, { state: "failed", message: error instanceof Error ? error.message : String(error) } as AgentSetupState] as const;
    }
  }));
  return Object.fromEntries(entries) as Record<AgentSetupKind, AgentSetupState>;
}
