import { definePlugin, ownMessageEndpoint, ownMessageEndpointEgress } from "@rabiroute/plugin-sdk";
import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { createEndpoint, hostModules } from "./runtime.mjs";

export const activate = definePlugin({
  async activate(context) {
    const host = context.services.require("host.message-endpoints@1").forActivation(context.config);
    await host.prepareModules([...egressModules, ...hostModules]);
    const egress = createEgress(host);
    ownMessageEndpointEgress(context, {
      type: "tiktok-business",
      operations: egress,
      sendVariants: [egress.tikTokBusinessTextVariant]
    });
    context.services.provide("endpoint.tiktok-business@1", Object.freeze({ type: "tiktok-business" }));
    ownMessageEndpoint(context, createEndpoint(host));
  }
}).activate;
