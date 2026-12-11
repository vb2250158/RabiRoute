import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "googlechat", operations: egress, sendVariants: [egress.googlechatTextVariant], dispose: () => egress.disposeGoogleChatClients() });
  ownMessageEndpointScan(context, { type: "googlechat", label: "Google Chat", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("googlechat");
    const current = routes.map(route => route.status.messageAdapters?.["googlechat"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "googlechat", label: "Google Chat", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.googlechat@1", Object.freeze({ type: "googlechat", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-googlechat-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Google Chat"
    },
    "endpointType": "googlechat",
    "catalog": {
      "title": "Google Chat",
      "note": "连接 Google Chat",
      "icon": "mdi-google",
      "group": {
        "id": "workspace",
        "title": "团队协作",
        "note": "连接团队协作与办公平台",
        "order": 15
      },
      "order": 36
    },
    "rendererId": "endpoint.googlechat.card.v1",
    "schemaId": "endpoint.googlechat.route.v1",
    "readCommandId": "endpoint.googlechat.route.read",
    "writeCommandId": "endpoint.googlechat.route.write",
    "icon": "mdi-google",
    "slot": "googlechat",
    "hosts": [
      "web"
    ],
    "order": 36
  }
});
} }).activate;
