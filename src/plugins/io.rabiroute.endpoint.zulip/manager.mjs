import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "zulip", operations: egress, sendVariants: [egress.zulipTextVariant], dispose: () => egress.disposeZulipClients() });
  ownMessageEndpointScan(context, { type: "zulip", label: "Zulip", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("zulip");
    const current = routes.map(route => route.status.messageAdapters?.["zulip"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "zulip", label: "Zulip", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.zulip@1", Object.freeze({ type: "zulip", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-zulip-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Zulip"
    },
    "endpointType": "zulip",
    "catalog": {
      "title": "Zulip",
      "note": "连接 Zulip 团队聊天",
      "icon": "mdi-chat-outline",
      "group": {
        "id": "workspace",
        "title": "团队协作",
        "note": "连接团队协作与办公平台",
        "order": 15
      },
      "order": 39
    },
    "rendererId": "endpoint.zulip.card.v1",
    "schemaId": "endpoint.zulip.route.v1",
    "readCommandId": "endpoint.zulip.route.read",
    "writeCommandId": "endpoint.zulip.route.write",
    "icon": "mdi-chat-outline",
    "slot": "zulip",
    "hosts": [
      "web"
    ],
    "order": 39
  }
});
} }).activate;
