import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "teams", operations: egress, sendVariants: [egress.teamsTextVariant], dispose: () => egress.disposeTeamsClients() });
  ownMessageEndpointScan(context, { type: "teams", label: "Microsoft Teams", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("teams");
    const current = routes.map(route => route.status.messageAdapters?.["teams"]);
    const ready = current.some(status => status && ["running", "ready", "listening"].includes(status.status));
    const credentialError = current.some(status => status?.status === "error");
    return { type: "teams", label: "Microsoft Teams", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [
      { id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 },
      { id: "credentials", label: "机器人凭据", required: true, ok: routes.length > 0 && !credentialError, detail: current.map(status => status?.lastError).filter(Boolean).join("；") },
      { id: "runtime", label: "回调入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") },
      { id: "jwt", label: "回调 JWT 完整校验", required: false, ok: false, detail: "当前仅校验 Bearer 头存在与 serviceUrl 白名单，建议在内网或反向代理层做完整校验" }
    ], warnings: [] };
  } });
  context.services.provide("endpoint.teams@1", Object.freeze({ type: "teams", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-teams-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Microsoft Teams"
    },
    "endpointType": "teams",
    "catalog": {
      "title": "Microsoft Teams",
      "note": "连接 Microsoft Teams 机器人",
      "icon": "mdi-microsoft-teams",
      "group": {
        "id": "workspace",
        "title": "团队协作",
        "note": "连接团队协作与办公平台",
        "order": 15
      },
      "order": 35
    },
    "rendererId": "endpoint.teams.card.v1",
    "schemaId": "endpoint.teams.route.v1",
    "readCommandId": "endpoint.teams.route.read",
    "writeCommandId": "endpoint.teams.route.write",
    "icon": "mdi-microsoft-teams",
    "slot": "teams",
    "hosts": [
      "web"
    ],
    "order": 35
  }
});
} }).activate;
