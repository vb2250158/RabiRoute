import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "sms", operations: egress, sendVariants: [egress.smsTextVariant], dispose: () => egress.disposeSmsClients() });
  ownMessageEndpointScan(context, { type: "sms", label: "短信", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("sms");
    const current = routes.map(route => route.status.messageAdapters?.["sms"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "sms", label: "短信", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.sms@1", Object.freeze({ type: "sms", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-sms-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "短信"
    },
    "endpointType": "sms",
    "catalog": {
      "title": "短信",
      "note": "连接 Twilio 兼容短信网关",
      "icon": "mdi-message-sms",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 45
    },
    "rendererId": "endpoint.sms.card.v1",
    "schemaId": "endpoint.sms.route.v1",
    "readCommandId": "endpoint.sms.route.read",
    "writeCommandId": "endpoint.sms.route.write",
    "icon": "mdi-message-sms",
    "slot": "sms",
    "hosts": [
      "web"
    ],
    "order": 45
  }
});
} }).activate;
