import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "discord", operations: egress, sendVariants: [egress.discordTextVariant], dispose: () => egress.disposeDiscordClients() });
  ownMessageEndpointScan(context, { type: "discord", label: "Discord", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("discord");
    const current = routes.map(route => route.status.messageAdapters?.["discord"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "discord", label: "Discord", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.discord@1", Object.freeze({ type: "discord", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-discord-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Discord"
    },
    "endpointType": "discord",
    "catalog": {
      "title": "Discord",
      "note": "连接 Discord 服务器频道与私信",
      "icon": "mdi-discord",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 32
    },
    "rendererId": "endpoint.discord.card.v1",
    "schemaId": "endpoint.discord.route.v1",
    "readCommandId": "endpoint.discord.route.read",
    "writeCommandId": "endpoint.discord.route.write",
    "icon": "mdi-discord",
    "slot": "discord",
    "hosts": [
      "web"
    ],
    "order": 32
  }
});
} }).activate;
