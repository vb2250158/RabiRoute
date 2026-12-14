import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
import { createImplementation, hostModules } from "./egress-runtime.mjs";
import { createDouyinSocialOperations } from "./socialOperations.mjs";

const label = "抖音企业号";
const icon = "mdi-music-note";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(hostModules);
  const egress = createImplementation(host);
  const routeFor = ({ gatewayId, routeId }) => {
    const definition = host.routeSnapshots("douyin").find(snapshot => snapshot.definition.id === gatewayId)?.definition;
    if (!definition || definition.enabled === false) return undefined;
    if (routeId === gatewayId) return definition;
    const profile = definition.routeProfiles?.find(item => item.id === routeId);
    return profile && profile.enabled !== false ? { ...definition, ...profile } : undefined;
  };
  const sendDouyinTextVariant = egress.createDouyinTextSender(routeFor);
  ownMessageEndpointEgress(context, { type: "douyin", operations: { sendDouyinTextVariant }, sendVariants: [egress.douyinTextVariant] });
  ownMessageEndpointScan(context, { type: "douyin", label, maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("douyin");
    const statuses = routes.map(route => route.status.messageAdapters?.douyin);
    return {
      type: "douyin", label, maturity: "experimental", installed: true,
      endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [
        { id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 },
        { id: "listener", label: "回调正在监听", required: true, ok: statuses.some(status => status?.connected === true) },
        { id: "signature", label: "已收到平台签名私信", required: true, ok: statuses.some(status => status?.authenticated === true) }
      ], warnings: []
    };
  } });
  context.services.provide("endpoint.douyin@1", Object.freeze({ type: "douyin", instanceId: context.identity.instanceId }));
  if (!host.manager.readOnly) context.effects.add(async () => {
    const operations = createDouyinSocialOperations({
      readAccount(selection) {
        const route = routeFor(selection);
        return route ? egress.readDouyinSettings(route) : undefined;
      }
    });
    const registration = await host.manager.routes.registerOperationsAsync(context.identity.instanceId, operations, context.lifecycle.signal);
    return () => registration.dispose();
  }, "register Douyin account data operations");
  context.contributions.register({
    kind: "message-endpoint-settings", id: "endpoint-douyin-card", value: {
      surface: "route.adapters", label: { fallback: label }, endpointType: "douyin",
      catalog: { title: label, note: "接收并回复企业号私信", icon,
        group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 }, order: 10 },
      rendererId: "endpoint.douyin.card.v1", schemaId: "endpoint.douyin.route.v1",
      readCommandId: "endpoint.douyin.route.read", writeCommandId: "endpoint.douyin.route.write",
      icon, slot: "douyin", hosts: ["web"], order: 10
    }
  });
} }).activate;
