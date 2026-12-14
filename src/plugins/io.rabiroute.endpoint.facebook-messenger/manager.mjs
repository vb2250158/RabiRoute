import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
import { createImplementation as createEgress, hostModules } from "./egress-runtime.mjs";

const type = "facebook-messenger";
const label = "Facebook Page Messenger";
const icon = "mdi-facebook-messenger";

export const activate = definePlugin({
  async activate(context) {
    const host = context.services.require("host.message-endpoints@1");
    await host.prepareModules(hostModules);
    const egress = createEgress(host);
    ownMessageEndpointEgress(context, {
      type,
      operations: { sendFacebookMessengerTextVariant: input =>
        egress.sendFacebookMessengerTextVariant(input, host.manager.routeDataDir(input.routeId) || "") },
      sendVariants: [egress.facebookMessengerTextVariant]
    });
    ownMessageEndpointScan(context, { type, label, maturity: "experimental", mode: "immediate", async scan() {
      const routes = host.routeSnapshots(type);
      const statuses = routes.map(route => route.status.messageAdapters?.[type]);
      return { type, label, maturity: "experimental", installed: true,
        endpoints: routes.map(route => route.callback).filter(Boolean),
        requirements: [
          { id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 },
          { id: "runtime", label: "回调入口已监听", required: true, ok: statuses.some(status => status?.listenerReady === true) },
          { id: "account", label: "已收到签名回调", required: true, ok: statuses.some(status => status?.authenticated === true) }
        ], warnings: [] };
    } });
    context.services.provide("endpoint.facebook-messenger@1", Object.freeze({ type, instanceId: context.identity.instanceId }));
    context.contributions.register({
      kind: "message-endpoint-settings",
      id: "endpoint-facebook-messenger-card",
      value: {
        surface: "route.adapters", label: { fallback: label }, endpointType: type,
        catalog: {
          title: label, note: "接收和回复 Facebook 公共主页私信", icon,
          group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 },
          order: 30
        },
        rendererId: `endpoint.${type}.card.v1`, schemaId: `endpoint.${type}.route.v1`,
        readCommandId: `endpoint.${type}.route.read`, writeCommandId: `endpoint.${type}.route.write`,
        icon, slot: type, hosts: ["web"], order: 30
      }
    });
    context.effects.add(async () => {
      const registration = await host.manager.routes.registerOperationsAsync(context.identity.instanceId,
        egress.createFacebookMessengerAuthorizationOperations(host.manager, context.lifecycle.signal),
        context.lifecycle.signal);
      return () => registration.dispose();
    }, "Facebook Messenger authorization operations");
  }
}).activate;
