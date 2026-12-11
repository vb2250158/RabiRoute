import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "line", operations: egress, sendVariants: [egress.lineTextVariant], dispose: () => egress.disposeLineClients() });
  ownMessageEndpointScan(context, { type: "line", label: "LINE", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("line");
    const current = routes.map(route => route.status.messageAdapters?.["line"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "line", label: "LINE", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.line@1", Object.freeze({ type: "line", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-line-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "LINE"
    },
    "endpointType": "line",
    "catalog": {
      "title": "LINE",
      "note": "连接 LINE Messaging API",
      "icon": "mdi-chat",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 41
    },
    "rendererId": "endpoint.line.card.v1",
    "schemaId": "endpoint.line.route.v1",
    "readCommandId": "endpoint.line.route.read",
    "writeCommandId": "endpoint.line.route.write",
    "icon": "mdi-chat",
    "slot": "line",
    "hosts": [
      "web"
    ],
    "order": 41
  }
});
} }).activate;
