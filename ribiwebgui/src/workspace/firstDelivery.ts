import type { MetaPayload } from "../types";
import type { RoleCatalog } from "../stores/roleStore";

export const firstDeliverySteps = [
  { title: "选择角色", detail: "选择或创建本机角色，\n在角色配置中打开「消息连接器」。" },
  { title: "连接会话", detail: "添加 Codex，选已有任务和工作区，\n设为主控 Agent 并保存。" },
  { title: "测试投递", detail: "在「通道检查」中点击「投递测试」，\n到原 Codex 会话核对测试编号。" }
] as const;

export function canOfferRoleDelivery(meta: MetaPayload): boolean {
  const { health, routeLifecycle } = meta;
  return health?.live === true && health.businessReady === true && (health.state === "healthy" || health.state === "degraded")
    && routeLifecycle?.catalog?.state === "ready" && !!routeLifecycle.catalog.routeConfigHash;
}

export function canStartSetup(meta: MetaPayload, catalog: Readonly<RoleCatalog>): boolean {
  return canOfferRoleDelivery(meta) && catalog.loaded && !catalog.loading && !catalog.partial && !catalog.cached && !catalog.error && catalog.items.length === 0;
}
