import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "slack", operations: egress, sendVariants: [egress.slackTextVariant], dispose: () => egress.disposeSlackClients() });
  ownMessageEndpointScan(context, { type: "slack", label: "Slack", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("slack");
    const current = routes.map(route => route.status.messageAdapters?.["slack"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    const authenticated = current.some(status => status?.authenticated === true);
    return { type: "slack", label: "Slack", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }, { id: "auth", label: "Bot Token 已鉴权", required: true, ok: authenticated, detail: "需要 Bot Token 与 App-Level Token，并且 Slack 应用已启用 Socket Mode。" }], warnings: [] };
  } });
  context.services.provide("endpoint.slack@1", Object.freeze({ type: "slack", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-slack-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Slack"
    },
    "endpointType": "slack",
    "catalog": {
      "title": "Slack",
      "note": "连接 Slack 工作区的频道与私聊",
      "icon": "mdi-slack",
      "group": {
        "id": "workspace",
        "title": "团队协作",
        "note": "连接团队协作与办公平台",
        "order": 15
      },
      "order": 33
    },
    "rendererId": "endpoint.slack.card.v1",
    "schemaId": "endpoint.slack.route.v1",
    "readCommandId": "endpoint.slack.route.read",
    "writeCommandId": "endpoint.slack.route.write",
    "icon": "mdi-slack",
    "slot": "slack",
    "hosts": [
      "web"
    ],
    "order": 33
  }
});
} }).activate;
