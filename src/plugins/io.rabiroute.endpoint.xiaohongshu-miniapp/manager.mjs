import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
import { createImplementation, hostModules } from "./egress-runtime.mjs";

const type = "xiaohongshu-miniapp";
const label = "小红书小程序客服";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(hostModules);
  const { createXiaohongshuMiniappEgress, xiaohongshuMiniappTextVariant, createAccountOperations } = createImplementation(host);
  const { dispose, ...operations } = createXiaohongshuMiniappEgress(undefined, ({ gatewayId, routeId }) => {
    const route = host.routeSnapshots(type).find(snapshot => snapshot.definition.id === gatewayId)?.definition;
    if (!route || route.enabled === false) return "";
    if (routeId === gatewayId) return String(route.xiaohongshuMiniappAppId ?? "").trim();
    const profile = route.routeProfiles?.find(item => item.id === routeId);
    if (!profile || profile.enabled === false) return "";
    return String(profile.xiaohongshuMiniappAppId ?? route.xiaohongshuMiniappAppId ?? "").trim();
  });
  ownMessageEndpointEgress(context, { type, operations, sendVariants: [xiaohongshuMiniappTextVariant], dispose });
  ownMessageEndpointScan(context, {
    type, label, maturity: "experimental", mode: "immediate",
    async scan() {
      const routes = host.routeSnapshots(type);
      const statuses = routes.flatMap(route => route.status.messageAdapters?.[type] ?? []);
      return {
        type, label, maturity: "experimental", installed: true,
        endpoints: routes.map(route => route.callback).filter(Boolean),
        requirements: [
          { id: "route", label: "已配置小红书小程序客服 Route", required: true, ok: routes.length > 0 },
          { id: "callback", label: "回调已由小红书验证", required: true, ok: statuses.some(status => status.authenticated === true) }
        ],
        warnings: []
      };
    }
  });
  context.services.provide(`endpoint.${type}@1`, Object.freeze({ type, instanceId: context.identity.instanceId }));
  context.contributions.register({
    kind: "message-endpoint-settings",
    id: "endpoint-xiaohongshu-miniapp-card",
    value: {
      surface: "route.adapters",
      label: { fallback: label },
      endpointType: type,
      catalog: {
        title: label, note: "接收小程序用户咨询并发送客服回复", icon: "mdi-book-open-variant",
        group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 }, order: 30
      },
      rendererId: `endpoint.${type}.card.v1`,
      schemaId: `endpoint.${type}.route.v1`,
      readCommandId: `endpoint.${type}.route.read`,
      writeCommandId: `endpoint.${type}.route.write`,
      icon: "mdi-book-open-variant", slot: type, hosts: ["web"], order: 30
    }
  });
  context.effects.add(async () => {
    const registration = await host.manager.routes.registerOperationsAsync(
      context.identity.instanceId,
      createAccountOperations({ endpointType: type, platform: "xiaohongshu", manager: host.manager }),
      context.lifecycle.signal);
    return () => registration.dispose();
  }, "小红书账号凭据 operations");
} }).activate;
