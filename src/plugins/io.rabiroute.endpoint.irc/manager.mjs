import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "irc", operations: egress, sendVariants: [egress.ircTextVariant], dispose: () => egress.disposeIrcClients() });
  ownMessageEndpointScan(context, { type: "irc", label: "IRC", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("irc");
    const current = routes.map(route => route.status.messageAdapters?.["irc"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "irc", label: "IRC", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.irc@1", Object.freeze({ type: "irc", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-irc-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "IRC"
    },
    "endpointType": "irc",
    "catalog": {
      "title": "IRC",
      "note": "连接 IRC 频道与私聊",
      "icon": "mdi-console-network",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 43
    },
    "rendererId": "endpoint.irc.card.v1",
    "schemaId": "endpoint.irc.route.v1",
    "readCommandId": "endpoint.irc.route.read",
    "writeCommandId": "endpoint.irc.route.write",
    "icon": "mdi-console-network",
    "slot": "irc",
    "hosts": [
      "web"
    ],
    "order": 43
  }
});
} }).activate;
