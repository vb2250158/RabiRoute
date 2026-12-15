import { definePlugin, ownMessageEndpoint, ownMessageEndpointEgress } from "@rabiroute/plugin-sdk";
import { createImplementation } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1").forActivation(context.config);
  await host.prepareModules(["config", "forwarding"]);
  const { config } = host.module("config");
  const { adapter, egress } = createImplementation(host);
  ownMessageEndpointEgress(context, egress("douyin", () => ({ route: config, directory: config.dataDir }), context.lifecycle.signal));
  context.services.provide("endpoint.douyin-personal@1", Object.freeze({ type: "douyin-personal" }));
  ownMessageEndpoint(context, adapter("douyin", config, host.module("forwarding").forwardMessageWithCompletion));
} }).activate;
