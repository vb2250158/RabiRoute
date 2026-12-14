import { definePlugin, ownMessageEndpoint, ownMessageEndpointEgress } from "@rabiroute/plugin-sdk";
import { createImplementation, hostModules as egressModules } from "./egress-runtime.mjs";
import { createEndpoint, hostModules } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const type = "xiaohongshu-miniapp";
  const runtime = context.services.require("host.message-endpoints@1");
  const host = runtime.forActivation(context.config);
  await host.prepareModules([...new Set([...egressModules, ...hostModules])]);
  const { createXiaohongshuMiniappEgress, xiaohongshuMiniappTextVariant } = createImplementation(host);
  const { dispose, ...operations } = createXiaohongshuMiniappEgress();
  ownMessageEndpointEgress(context, { type, operations, sendVariants: [xiaohongshuMiniappTextVariant], dispose });
  context.services.provide(`endpoint.${type}@1`, Object.freeze({ type }));
  ownMessageEndpoint(context, createEndpoint(host));
} }).activate;
