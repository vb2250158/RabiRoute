import { definePlugin, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
import { createImplementation as createEgress, hostModules } from "./egress-runtime.mjs";

const type = "bilibili-inbox";
const label = "哔哩哔哩消息";
const icon = "mdi-television-classic";

export const activate = definePlugin({
  async activate(context) {
    const host = context.services.require("host.message-endpoints@1");
    await host.prepareModules(hostModules);
    const egress = createEgress(host);
    ownMessageEndpointScan(context, { type, label, maturity: "experimental", mode: "immediate", async scan() {
      const routes = host.routeSnapshots(type);
      const statuses = routes.map(route => route.status.messageAdapters?.[type]);
      return { type, label, maturity: "experimental", installed: true,
        endpoints: routes.map(route => route.callback).filter(Boolean),
        requirements: [
          { id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 },
          { id: "account", label: "B 站账号已验证", required: true, ok: statuses.some(status => status?.authenticated === true) }
        ], warnings: [] };
    } });
    context.services.provide("endpoint.bilibili-inbox@1", Object.freeze({ type, instanceId: context.identity.instanceId }));
    context.contributions.register({
      kind: "message-endpoint-settings",
      id: "endpoint-bilibili-inbox-card",
      value: {
        surface: "route.adapters", label: { fallback: label }, endpointType: type,
        catalog: {
          title: label, note: "接收 B 站新私信、收到的赞、回复和 @ 消息（只读）", icon,
          group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 },
          order: 34
        },
        rendererId: `endpoint.${type}.card.v1`, schemaId: `endpoint.${type}.route.v1`,
        readCommandId: `endpoint.${type}.route.read`, writeCommandId: `endpoint.${type}.route.write`,
        icon, slot: type, hosts: ["web"], order: 30
      }
    });
    context.effects.add(async () => {
      const registration = await host.manager.routes.registerOperationsAsync(context.identity.instanceId,
        egress.createBilibiliInboxAuthorizationOperations(host.manager, context.lifecycle.signal),
        context.lifecycle.signal);
      return () => registration.dispose();
    }, "哔哩哔哩消息 authorization operations");
  }
}).activate;
