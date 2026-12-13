/**
 * Agent 端对「随请求下发哪些执行选项」的支持表。
 *
 * 与 `agentDeliverySupport` 同构：原先散在 `resolveEndpointExecutionOptions` 里的
 * `agentAdapter === "codex"` / `=== "dsh"` / `=== "deviceAgent"` 判断，全部收敛到这里，
 * 由各端在 adapter 创建时按 manifest 的 `capabilities.executionControls` 登记。
 *
 * 判定处只查表；未登记的端一律视为「不接受任何执行选项」，与改造前一致。
 */
export type AgentExecutionControls = {
  /** 允许应用 model / reasoningEffort / sandbox。 */
  readonly modelControls: boolean;
  /** 未显式指定时继承 Route 保存的默认 model 与 reasoningEffort。 */
  readonly inheritsRouteDefaults: boolean;
  /** 完全自管运行时：任何 PC 执行选项都拒绝，不让 RabiRoute 代它解释。 */
  readonly selfManagedRuntime: boolean;
  /** 可随请求下发的端专属连接字段名，例如 DSH 的 `dshBaseUrl`。 */
  readonly connectionFields: readonly string[];
};

const registered = new Map<string, AgentExecutionControls>();

/**
 * manifest 的编译期快照，只作兜底（纯函数调用、测试场景里 adapter 未启动）。
 * **改这里必须同步改对应 `agent-adapter.json` 的 `executionControls`**，
 * `agentExecutionControls.test.ts` 会比对两者。
 */
const manifestDefaults: Readonly<Record<string, AgentExecutionControls>> = {
  codex: { modelControls: true, inheritsRouteDefaults: true, selfManagedRuntime: false, connectionFields: [] },
  dsh: { modelControls: false, inheritsRouteDefaults: false, selfManagedRuntime: false, connectionFields: ["dshBaseUrl"] },
  deviceAgent: { modelControls: false, inheritsRouteDefaults: false, selfManagedRuntime: true, connectionFields: [] }
};

const none: AgentExecutionControls = {
  modelControls: false, inheritsRouteDefaults: false, selfManagedRuntime: false, connectionFields: []
};

/** 由 adapter 启动时调用；传 undefined 表示撤销登记，回落到快照。 */
export function registerAgentExecutionControls(type: string, controls: AgentExecutionControls | undefined): void {
  const key = type.trim();
  if (!key) return;
  if (!controls) {
    registered.delete(key);
    return;
  }
  registered.set(key, controls);
}

/** 查询某个端的执行选项能力；未登记返回「全部不接受」。 */
export function agentExecutionControls(type: string | undefined): AgentExecutionControls {
  if (!type) return none;
  return registered.get(type.trim()) ?? manifestDefaults[type.trim()] ?? none;
}

/** 兜底表里的端名，供一致性测试使用。 */
export function manifestDefaultExecutionTypes(): string[] {
  return Object.keys(manifestDefaults).sort();
}

/** 兜底表的只读副本，供一致性测试使用。 */
export function manifestDefaultExecutionControls(type: string): AgentExecutionControls | undefined {
  return manifestDefaults[type];
}

/**
 * 把 manifest 的 `capabilities.executionControls` 换算成登记项。
 *
 * 返回 undefined 表示该端不声明任何执行选项能力——等价于全部不接受，
 * 不必在 manifest 里写一堆 false。
 */
export function executionControlsFromManifest(value: unknown): AgentExecutionControls | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as {
    modelControls?: unknown; inheritsRouteDefaults?: unknown;
    selfManagedRuntime?: unknown; connectionFields?: unknown;
  };
  const connectionFields = Array.isArray(record.connectionFields)
    ? record.connectionFields.filter((field): field is string => typeof field === "string" && Boolean(field.trim()))
    : [];
  const controls: AgentExecutionControls = {
    modelControls: record.modelControls === true,
    inheritsRouteDefaults: record.inheritsRouteDefaults === true,
    selfManagedRuntime: record.selfManagedRuntime === true,
    connectionFields
  };
  if (!controls.modelControls && !controls.inheritsRouteDefaults && !controls.selfManagedRuntime
    && controls.connectionFields.length === 0) return undefined;
  return controls;
}

/** 测试用：清空登记表。生产代码不要调用。 */
export function resetAgentExecutionControlsForTests(): void {
  registered.clear();
}
