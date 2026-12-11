import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "dingtalk", operations: egress, sendVariants: [egress.dingtalkTextVariant], dispose: () => egress.disposeDingtalkClients() });
  ownMessageEndpointScan(context, { type: "dingtalk", label: "钉钉", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("dingtalk");
    const current = routes.map(route => route.status.messageAdapters?.["dingtalk"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "dingtalk", label: "钉钉", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.dingtalk@1", Object.freeze({ type: "dingtalk", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-dingtalk-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "钉钉"
    },
    "endpointType": "dingtalk",
    "catalog": {
      "title": "钉钉",
      "note": "连接钉钉机器人与团队群聊",
      "icon": "mdi-forum",
      "group": {
        "id": "workspace",
        "title": "团队协作",
        "note": "连接团队协作与办公平台",
        "order": 15
      },
      "order": 34
    },
    "rendererId": "endpoint.dingtalk.card.v1",
    "schemaId": "endpoint.dingtalk.route.v1",
    "readCommandId": "endpoint.dingtalk.route.read",
    "writeCommandId": "endpoint.dingtalk.route.write",
    "icon": "mdi-forum",
    "slot": "dingtalk",
    "hosts": [
      "web"
    ],
    "order": 34
  }
});
} }).activate;
