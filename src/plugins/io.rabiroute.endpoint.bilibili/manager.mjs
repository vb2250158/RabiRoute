import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";

import { createImplementation as createEgress, hostModules } from "./egress-runtime.mjs";

const label = "哔哩哔哩";
const icon = "mdi-television-play";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  await host.prepareModules(hostModules);
  const egress = createEgress(host);
  context.services.provide("endpoint.bilibili@1", Object.freeze({ type: "bilibili", instanceId: context.identity.instanceId }));
  const socialMedia = context.services.optional("manager.social-media@1");
  ownMessageEndpointEgress(context, egress.createBilibiliVideoEgress(host.manager, socialMedia));
  ownMessageEndpointScan(context, { type: "bilibili", label, maturity: "experimental", mode: "immediate", async scan() {
    const routes = host.routeSnapshots("bilibili");
    const statuses = routes.map(route => route.status.messageAdapters?.bilibili);
    return {
      type: "bilibili", label, maturity: "experimental", installed: true, endpoints: [],
      requirements: [
        { id: "route", label: "已配置消息端", required: true, ok: routes.length > 0 },
        { id: "connected", label: "私信或直播已连接", required: true, ok: statuses.some(status => status?.authenticated === true) }
      ],
      warnings: []
    };
  } });
  context.contributions.register({
    kind: "message-endpoint-settings", id: "endpoint-bilibili-card", value: {
      surface: "route.adapters", label: { fallback: label }, endpointType: "bilibili",
      catalog: { title: label, note: "接收 B 站私信、赞、回复、@ 和直播弹幕，支持视频投稿", icon,
        group: { id: "social", title: "社媒平台", note: "连接平台账号的私信与互动消息", order: 15 }, order: 5 },
      rendererId: "endpoint.bilibili.card.v1", schemaId: "endpoint.bilibili.route.v1",
      readCommandId: "endpoint.bilibili.route.read", writeCommandId: "endpoint.bilibili.route.write",
      icon, slot: "bilibili", hosts: ["web"], order: 5
    }
  });
  context.effects.add(async () => {
    const registration = await host.manager.routes.registerOperationsAsync(context.identity.instanceId,
      egress.createBilibiliInboxAuthorizationOperations(host.manager, context.lifecycle.signal),
      context.lifecycle.signal);
    return () => registration.dispose();
  }, "哔哩哔哩消息 authorization operations");
} }).activate;
