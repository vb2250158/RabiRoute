import { definePlugin, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";

const label = "哔哩哔哩直播";
const icon = "mdi-television-play";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  context.services.provide("endpoint.bilibili@1", Object.freeze({ type: "bilibili", instanceId: context.identity.instanceId }));
  ownMessageEndpointScan(context, { type: "bilibili", label, maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("bilibili");
    const statuses = routes.map(route => route.status.messageAdapters?.bilibili);
    return {
      type: "bilibili", label, maturity: "experimental", installed: true, endpoints: [],
      requirements: [
        { id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 },
        { id: "connected", label: "已认证直播间", required: true, ok: statuses.some(status => status?.authenticated === true) }
      ],
      warnings: []
    };
  } });
  context.contributions.register({
    kind: "message-endpoint-settings", id: "endpoint-bilibili-card", value: {
      surface: "route.adapters", label: { fallback: label }, endpointType: "bilibili",
      catalog: { title: label, note: "B站弹幕、礼物、点赞和开播下播", icon,
        group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 }, order: 5 },
      rendererId: "endpoint.bilibili.card.v1", schemaId: "endpoint.bilibili.route.v1",
      readCommandId: "endpoint.bilibili.route.read", writeCommandId: "endpoint.bilibili.route.write",
      icon, slot: "bilibili", hosts: ["web"], order: 5
    }
  });
} }).activate;
