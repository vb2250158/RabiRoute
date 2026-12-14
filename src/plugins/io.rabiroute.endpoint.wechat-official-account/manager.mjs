import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
import { createImplementation, hostModules } from "./egress-runtime.mjs";

const type = "wechat-official-account";
const label = "微信公众号";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(hostModules);
  const { createWechatOfficialAccountEgress, wechatOfficialAccountTextVariant } = createImplementation(host);
  const { dispose, ...operations } = createWechatOfficialAccountEgress(undefined, ({ gatewayId, routeId }) => {
    const route = host.routeSnapshots(type).find(snapshot => snapshot.definition.id === gatewayId)?.definition;
    if (!route || route.enabled === false) return "";
    if (routeId === gatewayId) return String(route.wechatOfficialAccountAppId ?? "").trim();
    const profile = route.routeProfiles?.find(item => item.id === routeId);
    if (!profile || profile.enabled === false) return "";
    return String(profile.wechatOfficialAccountAppId ?? route.wechatOfficialAccountAppId ?? "").trim();
  });
  ownMessageEndpointEgress(context, { type, operations, sendVariants: [wechatOfficialAccountTextVariant], dispose });
  ownMessageEndpointScan(context, {
    type, label, maturity: "experimental", mode: "immediate",
    async scan() {
      const routes = host.routeSnapshots(type);
      const statuses = routes.flatMap(route => route.status.messageAdapters?.[type] ?? []);
      return {
        type, label, maturity: "experimental", installed: true,
        endpoints: routes.map(route => route.callback).filter(Boolean),
        requirements: [
          { id: "route", label: "已配置微信公众号 Route", required: true, ok: routes.length > 0 },
          { id: "callback", label: "回调已由微信验证", required: true, ok: statuses.some(status => status.authenticated === true) }
        ],
        warnings: []
      };
    }
  });
  context.services.provide(`endpoint.${type}@1`, Object.freeze({ type, instanceId: context.identity.instanceId }));
  context.contributions.register({
    kind: "message-endpoint-settings",
    id: "endpoint-wechat-official-account-card",
    value: {
      surface: "route.adapters",
      label: { fallback: label },
      endpointType: type,
      catalog: {
        title: label, note: "接收公众号用户消息并发送客服回复", icon: "mdi-wechat",
        group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 }, order: 20
      },
      rendererId: `endpoint.${type}.card.v1`,
      schemaId: `endpoint.${type}.route.v1`,
      readCommandId: `endpoint.${type}.route.read`,
      writeCommandId: `endpoint.${type}.route.write`,
      icon: "mdi-wechat", slot: type, hosts: ["web"], order: 20
    }
  });
} }).activate;
