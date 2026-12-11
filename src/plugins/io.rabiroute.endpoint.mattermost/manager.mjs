import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "mattermost", operations: egress, sendVariants: [egress.mattermostTextVariant], dispose: () => egress.disposeMattermostClients() });
  ownMessageEndpointScan(context, { type: "mattermost", label: "Mattermost", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("mattermost");
    const current = routes.map(route => route.status.messageAdapters?.["mattermost"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "mattermost", label: "Mattermost", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.mattermost@1", Object.freeze({ type: "mattermost", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-mattermost-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Mattermost"
    },
    "endpointType": "mattermost",
    "catalog": {
      "title": "Mattermost",
      "note": "连接 Mattermost 服务器",
      "icon": "mdi-message-text",
      "group": {
        "id": "workspace",
        "title": "团队协作",
        "note": "连接团队协作与办公平台",
        "order": 15
      },
      "order": 38
    },
    "rendererId": "endpoint.mattermost.card.v1",
    "schemaId": "endpoint.mattermost.route.v1",
    "readCommandId": "endpoint.mattermost.route.read",
    "writeCommandId": "endpoint.mattermost.route.write",
    "icon": "mdi-message-text",
    "slot": "mattermost",
    "hosts": [
      "web"
    ],
    "order": 38
  }
});
} }).activate;
