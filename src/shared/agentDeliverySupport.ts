import { AGENT_ADAPTER_LABELS, AGENT_DELIVERY_DEFAULTS } from "./generatedAgentCapabilities.js";

/**
 * Agent 端对「发消息时怎么投递」的支持登记表。
 *
 * 原先是 `if (provider !== "codex" && provider !== "dsh" && provider !== "workbuddy" ...)`
 * 这样的端名硬编码：每加一个支持选定投递方式的端，就要回来改一次判断式，还会漏。
 *
 * 现在改由各端自己登记：adapter 启动时把 manifest 里 `capabilities.turnDelivery` 换算成本表，
 * 通过 `registerAgentDeliverySupport` 写入。判定处只查表，不认识任何具体端名。
 *
 * 未登记的端一律视为「不支持选定投递方式」——与引入本表之前的行为一致。
 */
export type AgentDeliverySupport = {
  /** 支持插入（steer）：把消息插进正在生成的那一轮。 */
  readonly insert: boolean;
  /** 支持排队（queue）：等当前这一轮结束后再发送。 */
  readonly queue: boolean;
  /** 端方专属的请求字段名；缺省时走通用的 `deliveryMode`。 */
  readonly field?: string;
  /** 展示名，用于错误消息（例如「WorkBuddy」）。缺省时用端 type。 */
  readonly label?: string;
  /**
   * 未显式指定时该端自己用的兜底值。例如 WorkBuddy 在「不提要求」时用 `direct`，
   * MiniMax Code 在「不提要求」时用 `queue`。缺省时沿用调用方传来的 defaultDeliveryMode。
   */
  readonly fallbackMode?: string;
};

const registered = new Map<string, AgentDeliverySupport>();

/**
 * 兜底数据不再手写：由 `scripts/generate-agent-capability-defaults.mjs` 从**所有**端的
 * `agent-adapter.json` 生成。手写表会漏端、会漂移，也会让人以为要给每个新端在本文件里加一行。
 *
 * 运行时以 adapter 注册的为准；生成快照只服务无插件上下文的纯函数与测试。
 */

/** 所有被某个端占用的端专属投递字段；供「该字段只属于某端」的校验遍历。 */
export function agentDeliveryFields(): string[] {
  const fields = new Set<string>();
  for (const support of [...Object.values(AGENT_DELIVERY_DEFAULTS), ...registered.values()]) {
    if (support.field) fields.add(support.field);
  }
  return [...fields].sort();
}

/** 反查某个端专属字段归谁所有；没有登记时返回 undefined，调用方跳过校验。运行时登记优先。 */
export function agentDeliveryFieldOwner(field: string): { type: string; label: string } | undefined {
  for (const [type, support] of registered) {
    if (support.field === field) return { type, label: support.label ?? AGENT_ADAPTER_LABELS[type] ?? type };
  }
  for (const [type, support] of Object.entries(AGENT_DELIVERY_DEFAULTS)) {
    if (support.field === field) return { type, label: AGENT_ADAPTER_LABELS[type] ?? type };
  }
  return undefined;
}

/** 兜底表里的端名，供一致性测试使用。 */
export function manifestDefaultDeliveryTypes(): string[] {
  return Object.keys(AGENT_DELIVERY_DEFAULTS).sort();
}

/** 兜底表的只读副本，供一致性测试使用。 */
export function manifestDefaultDeliverySupport(type: string): AgentDeliverySupport | undefined {
  return AGENT_DELIVERY_DEFAULTS[type];
}

/** 由 adapter 启动时调用。重复注册以最后一次为准，便于热重载。 */
export function registerAgentDeliverySupport(type: string, support: AgentDeliverySupport | undefined): void {
  const key = type.trim();
  if (!key) return;
  if (!support) {
    registered.delete(key);
    return;
  }
  registered.set(key, support);
}

/** 查询某个端登记的投递能力；先看运行时登记，再回落到 manifest 快照。 */
export function agentDeliverySupport(type: string | undefined): AgentDeliverySupport | undefined {
  if (!type) return undefined;
  const key = type.trim();
  return registered.get(key) ?? AGENT_DELIVERY_DEFAULTS[key];
}

/** 只读快照，用于诊断与测试；不要用它做业务判定。 */
export function registeredAgentDeliveryTypes(): string[] {
  return [...registered.keys()].sort();
}

/** 测试用：清空登记表。生产代码不要调用。 */
export function resetAgentDeliverySupportForTests(): void {
  registered.clear();
}

/**
 * 把 manifest 的 `capabilities.turnDelivery` 换算成登记项。
 *
 * 返回 undefined 表示该端不参与「选定投递方式」——要么没声明，要么 insert/queue 都不支持，
 * 这时 UI 上也应该显示「跟随 Agent 编辑器设置」而不是打钩。
 */
export function deliverySupportFromManifest(
  value: unknown
): AgentDeliverySupport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as { insert?: unknown; queue?: unknown; field?: unknown; fallbackMode?: unknown };
  const insert = record.insert === true;
  const queue = record.queue === true;
  if (!insert && !queue) return undefined;
  const field = typeof record.field === "string" && record.field.trim() ? record.field.trim() : undefined;
  const fallbackMode = typeof record.fallbackMode === "string" && record.fallbackMode.trim()
    ? record.fallbackMode.trim() : undefined;
  return { insert, queue, ...(field ? { field } : {}), ...(fallbackMode ? { fallbackMode } : {}) };
}
