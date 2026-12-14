import { definePlugin, ownMessageEndpoint, ownMessageEndpointEgress } from "@rabiroute/plugin-sdk";
import { createEndpoint, hostModules } from "./runtime.mjs";
import { createImplementation, hostModules as egressModules } from "./egress-runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1").forActivation(context.config);
  await host.prepareModules([...new Set([...hostModules, ...egressModules])]);
  const egress = createImplementation(host);
  ownMessageEndpointEgress(context, {
    type: "douyin", operations: { sendDouyinTextVariant: egress.sendDouyinTextVariant },
    sendVariants: [egress.douyinTextVariant]
  });
  context.services.provide("endpoint.douyin@1", Object.freeze({ type: "douyin" }));
  ownMessageEndpoint(context, createEndpoint(host));
} }).activate;
