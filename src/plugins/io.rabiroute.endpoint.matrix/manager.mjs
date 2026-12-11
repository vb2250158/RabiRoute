import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "matrix", operations: egress, sendVariants: [egress.matrixTextVariant], dispose: () => egress.disposeMatrixClients() });
  ownMessageEndpointScan(context, { type: "matrix", label: "Matrix", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("matrix");
    const current = routes.map(route => route.status.messageAdapters?.["matrix"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "matrix", label: "Matrix", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.matrix@1", Object.freeze({ type: "matrix", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-matrix-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "Matrix"
    },
    "endpointType": "matrix",
    "catalog": {
      "title": "Matrix",
      "note": "连接 Matrix 聊天室",
      "icon": "mdi-matrix",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 37
    },
    "rendererId": "endpoint.matrix.card.v1",
    "schemaId": "endpoint.matrix.route.v1",
    "readCommandId": "endpoint.matrix.route.read",
    "writeCommandId": "endpoint.matrix.route.write",
    "icon": "mdi-matrix",
    "slot": "matrix",
    "hosts": [
      "web"
    ],
    "order": 37
  }
});
} }).activate;
