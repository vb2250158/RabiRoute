import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "signal", operations: egress, sendVariants: [egress.signalTextVariant], dispose: () => egress.disposeSignalClients() });
  ownMessageEndpointScan(context, { type: "signal", label: "Signal", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("signal");
    const current = routes.map(route => route.status.messageAdapters?.["signal"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "signal", label: "Signal", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.signal@1", Object.freeze({ type: "signal", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-signal-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Signal"
    },
    "endpointType": "signal",
    "catalog": {
      "title": "Signal",
      "note": "连接 Signal 私聊与群聊",
      "icon": "mdi-shield-account",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 42
    },
    "rendererId": "endpoint.signal.card.v1",
    "schemaId": "endpoint.signal.route.v1",
    "readCommandId": "endpoint.signal.route.read",
    "writeCommandId": "endpoint.signal.route.write",
    "icon": "mdi-shield-account",
    "slot": "signal",
    "hosts": [
      "web"
    ],
    "order": 42
  }
});
} }).activate;
