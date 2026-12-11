import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "whatsapp", operations: egress, sendVariants: [egress.whatsappTextVariant], dispose: () => egress.disposeWhatsappClients() });
  ownMessageEndpointScan(context, { type: "whatsapp", label: "WhatsApp", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("whatsapp");
    const current = routes.map(route => route.status.messageAdapters?.["whatsapp"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "whatsapp", label: "WhatsApp", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.whatsapp@1", Object.freeze({ type: "whatsapp", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-whatsapp-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "WhatsApp"
    },
    "endpointType": "whatsapp",
    "catalog": {
      "title": "WhatsApp",
      "note": "连接 WhatsApp Cloud API",
      "icon": "mdi-whatsapp",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 40
    },
    "rendererId": "endpoint.whatsapp.card.v1",
    "schemaId": "endpoint.whatsapp.route.v1",
    "readCommandId": "endpoint.whatsapp.route.read",
    "writeCommandId": "endpoint.whatsapp.route.write",
    "icon": "mdi-whatsapp",
    "slot": "whatsapp",
    "hosts": [
      "web"
    ],
    "order": 40
  }
});
} }).activate;
