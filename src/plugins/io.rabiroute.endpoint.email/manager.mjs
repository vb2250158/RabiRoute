import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "email", operations: egress, sendVariants: [egress.emailTextVariant], dispose: () => egress.disposeEmailClients() });
  context.effects.add(async () => {
    const registration = await host.manager.routes.registerOperationsAsync(context.identity.instanceId,
      egress.createMailAuthorization(host.manager, context.lifecycle.signal), context.lifecycle.signal);
    return () => registration.dispose();
  }, "Mail OAuth");
  ownMessageEndpointScan(context, { type: "email", label: "邮件", maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("email");
    const current = routes.map(route => route.status.messageAdapters?.["email"]);
    const ready = current.some(status => status && ["running", "ready"].includes(status.status));
    return { type: "email", label: "邮件", maturity: "experimental", installed: routes.length > 0, endpoints: routes.map(route => route.callback).filter(Boolean), requirements: [{ id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 }, { id: "runtime", label: "入口运行状态", required: true, ok: ready, detail: current.map(status => status?.message).filter(Boolean).join("；") }], warnings: [] };
  } });
  context.services.provide("endpoint.email@1", Object.freeze({ type: "email", instanceId: context.identity.instanceId }));
  context.contributions.register({
  "kind": "message-endpoint-settings",
  "id": "endpoint-email-card",
  "value": {
    "surface": "route.adapters",
    "label": {
      "fallback": "邮件"
    },
    "endpointType": "email",
    "catalog": {
      "title": "邮件",
      "note": "用 SMTP 与 IMAP 连接邮箱收发邮件消息",
      "icon": "mdi-email-outline",
      "group": {
        "id": "chat",
        "title": "聊天平台",
        "note": "连接群聊、私聊和协作平台",
        "order": 10
      },
      "order": 44
    },
    "rendererId": "endpoint.email.card.v1",
    "schemaId": "endpoint.email.route.v1",
    "readCommandId": "endpoint.email.route.read",
    "writeCommandId": "endpoint.email.route.write",
    "icon": "mdi-email-outline",
    "slot": "email",
    "hosts": [
      "web"
    ],
    "order": 44
  }
});
} }).activate;
