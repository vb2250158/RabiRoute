import { definePlugin, ownMessageEndpoint, ownMessageEndpointEgress } from "@rabiroute/plugin-sdk";
import { createImplementation, hostModules as egressModules } from "./egress-runtime.mjs";
import { createEndpoint, hostModules } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const type = "wechat-official-account";
  const runtime = context.services.require("host.message-endpoints@1");
  const host = runtime.forActivation(context.config);
  await host.prepareModules([...new Set([...egressModules, ...hostModules])]);
  const { createWechatOfficialAccountEgress, wechatOfficialAccountTextVariant } = createImplementation(host);
  const { dispose, ...operations } = createWechatOfficialAccountEgress();
  ownMessageEndpointEgress(context, { type, operations, sendVariants: [wechatOfficialAccountTextVariant], dispose });
  context.services.provide(`endpoint.${type}@1`, Object.freeze({ type }));
  ownMessageEndpoint(context, createEndpoint(host));
} }).activate;
