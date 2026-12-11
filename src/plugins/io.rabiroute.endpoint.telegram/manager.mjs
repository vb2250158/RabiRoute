import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "telegram", operations: egress, sendVariants: [egress.telegramTextVariant], dispose: () => egress.disposeTelegramClients() });
  ownMessageEndpointScan(context, { type: "telegram", label: "Telegram", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("telegram");
    const current = routes.map(route => route.status.messageAdapters?.["telegram"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "telegram", label: "Telegram", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.telegram@1", Object.freeze({ type: "telegram", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-telegram-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Telegram"
    },
    "endpointType": "telegram",
    "catalog": {
      "title": "Telegram",
      "note": "连接 Telegram 机器人消息",
      "icon": "mdi-send",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 31
    },
    "rendererId": "endpoint.telegram.card.v1",
    "schemaId": "endpoint.telegram.route.v1",
    "readCommandId": "endpoint.telegram.route.read",
    "writeCommandId": "endpoint.telegram.route.write",
    "icon": "mdi-send",
    "slot": "telegram",
    "hosts": [
      "web"
    ],
    "order": 31
  }
});
} }).activate;
